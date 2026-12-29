/**
 * dsh-session-import — Host half.
 *
 * Registers owner-only bridge routes under `/api/dsh-session-import/*` for
 * browsing local folders, scanning DSH session logs, listing workspaces, making
 * a folder, and importing selected logs as new session copies.
 *
 * Only Node built-ins and DSH services injected through the plugin context are
 * used; this package has no npm dependencies.
 *
 * @module dsh-session-import
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

export const name = 'dsh-session-import'
export const inject = ['connection', 'agents', 'sessionData', 'workspaceRegistry']

const API_PREFIX = '/api/dsh-session-import'
const SESSION_FORMAT_VERSION = 4
const MAX_FILE_BYTES = 64 * 1024 * 1024
const MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024
const MAX_SCAN_DEPTH = 6
const MAX_SCAN_DIRS = 4000
const MAX_SCAN_SESSIONS = 500
const MAX_IMPORT_FILES = 500
const MAX_BROWSE_DIRS = 2000
const MAX_TITLE_CHARS = 100
const LOG_FILE_PATTERN = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/i
const EVENT_ENVELOPE_KEYS = new Set(['type', 'seq', 'time', 'data', 'ignorable', 'sourceEventSeqs', 'surfaceOp'])

/** Directories that never hold DSH session logs and can be very large. */
const SKIP_DIR_NAMES = new Set([
  'node_modules', '.git', '.hg', '.svn', '.cache', '.npm', '.pnpm-store', '.yarn',
  '.cargo', '.rustup', '.gradle', '.m2', '.venv', 'venv', '__pycache__',
  '.next', '.nuxt', 'Library', 'AppData',
])

class ApiError extends Error {
  /**
   * @param {string} code Machine-readable error code returned to the client.
   * @param {string} [detail] Technical detail; the client localizes the code.
   * @param {{ status?: number, failures?: Array<{ path: string, title: string | null, code: string, detail: string }> }} [options]
   */
  constructor(code, detail = '', options = {}) {
    super(detail || code)
    this.name = 'ApiError'
    this.code = code
    this.detail = detail
    this.status = options.status ?? defaultStatus(code)
    if (options.failures !== undefined) this.failures = options.failures
  }
}

function defaultStatus(code) {
  if (code === 'NOT_FOUND' || code === 'SESSION_NOT_FOUND' || code === 'WORKSPACE_NOT_FOUND') return 404
  return 400
}

function errorInfo(error) {
  if (error instanceof ApiError) {
    const info = { code: error.code, detail: error.detail, message: error.message }
    if (error.failures !== undefined) info.failures = error.failures
    return info
  }
  const message = error instanceof Error ? error.message : String(error)
  return { code: 'INTERNAL', detail: message, message }
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorDetail(target, error) {
  const code = error && typeof error === 'object' && typeof error.code === 'string' ? `${error.code}: ` : ''
  const message = error instanceof Error ? error.message : String(error)
  return `${target}: ${code}${message}`
}

function describeError(error) {
  return error instanceof Error ? error.message : String(error)
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

function homeDirectory() {
  return homedir()
}

function dshSessionsDirectory() {
  return join(homeDirectory(), '.dsh', 'sessions')
}

/**
 * Expand `~`, resolve relative paths, and reject empty / NUL-containing input.
 * @param {unknown} input
 * @returns {string} absolute path (not necessarily existing)
 */
function resolveUserPath(input) {
  if (typeof input !== 'string') throw new ApiError('INVALID_PATH', 'path must be a string')
  const raw = input.trim()
  if (raw === '' || raw.includes('\0')) throw new ApiError('INVALID_PATH', 'path is empty or contains a NUL byte')
  const home = homeDirectory()
  let expanded = raw
  if (raw === '~') expanded = home
  else if (raw.startsWith('~/') || raw.startsWith('~\\')) expanded = join(home, raw.slice(2))
  return resolve(expanded)
}

function mapFsError(error, target, overrides = {}) {
  if (error instanceof ApiError) return error
  const code = error && typeof error === 'object' ? error.code : undefined
  if (code === 'ENOENT' || code === 'ELOOP') return new ApiError(overrides.missing ?? 'NOT_FOUND', target)
  if (code === 'ENOTDIR') return new ApiError('NOT_DIRECTORY', target)
  if (code === 'EISDIR') return new ApiError('NOT_FILE', target)
  if (code === 'EACCES' || code === 'EPERM') return new ApiError(overrides.denied ?? 'READ_FAILED', errorDetail(target, error))
  return new ApiError(overrides.failed ?? 'READ_FAILED', errorDetail(target, error))
}

async function pathIsDirectory(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Session logs
// ---------------------------------------------------------------------------

function fileVersionFromName(fileName) {
  const match = LOG_FILE_PATTERN.exec(fileName)
  if (!match) return undefined
  return match[1] === undefined ? 0 : Number(match[1])
}

/**
 * @param {unknown} header
 * @param {string} filePath
 */
function validateHeader(header, filePath) {
  if (!isRecord(header)) throw new ApiError('INVALID_SESSION_LOG', `${filePath}: first line is not a session header`)
  if (header.type !== 'session') throw new ApiError('INVALID_SESSION_LOG', `${filePath}: first line is not a session header`)
  if (typeof header.version === 'number' && header.version !== SESSION_FORMAT_VERSION) {
    throw new ApiError('UNSUPPORTED_VERSION', `v${header.version}`)
  }
  if (header.version !== SESSION_FORMAT_VERSION) {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: missing or invalid session format version`)
  }
  if (typeof header.id !== 'string' || header.id.length === 0) {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: session header id must be a non-empty string`)
  }
  if (!Number.isSafeInteger(header.createdAt) || header.createdAt < 0) {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: session header createdAt must be a non-negative integer`)
  }
  if (typeof header.isSeeded !== 'boolean') {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: session header isSeeded must be a boolean`)
  }
  if (header.cwd !== undefined && typeof header.cwd !== 'string') {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: session header cwd must be a string when present`)
  }
  if (header.agentPreset !== undefined && typeof header.agentPreset !== 'string') {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: session header agentPreset must be a string when present`)
  }
}

/**
 * Validate the structurally required fields of one event. Full DSH event
 * semantics are checked by `sessionData.create` when a session is written.
 */
function validateEvent(event, index, filePath) {
  if (!isRecord(event)) throw new ApiError('INVALID_SESSION_LOG', `${filePath}: event ${index} is not an object`)
  for (const key of Object.keys(event)) {
    if (!EVENT_ENVELOPE_KEYS.has(key)) {
      throw new ApiError('INVALID_SESSION_LOG', `${filePath}: event ${index} has unexpected field ${key}`)
    }
  }
  if (typeof event.type !== 'string' || event.type.length === 0) {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: event ${index} has no type`)
  }
  if (!Number.isSafeInteger(event.time)) {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: event ${index} has an invalid time`)
  }
  if (!isRecord(event.data)) {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: event ${index} has an invalid data field`)
  }
  if (event.ignorable !== undefined && event.ignorable !== true) {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: event ${index} ignorable must be true when present`)
  }
  if (!Number.isSafeInteger(event.seq) || Object.is(event.seq, -0) || event.seq !== index) {
    throw new ApiError('INVALID_SESSION_LOG', `${filePath}: event ${index} has seq ${String(event.seq)}`)
  }
}

function isInheritedSeedMarker(event) {
  return isRecord(event) && event.type === 'session/end-seed' && isRecord(event.data) && event.data.inherited === true
}

/**
 * Enforce the inherited-prefix cut rules used by Session construction.
 * @returns {number} inheritedEventCount (0 for an unseeded log)
 */
function validateInheritedCut(header, events, filePath) {
  if (header.isSeeded) {
    let lastMarker = -1
    for (let index = 0; index < events.length; index += 1) {
      if (isInheritedSeedMarker(events[index])) lastMarker = index
    }
    if (lastMarker < 0) {
      throw new ApiError(
        'SEEDED_NO_MARKER',
        `${filePath}: seeded session lacks a session/end-seed event whose data.inherited is true`,
      )
    }
    return lastMarker
  }
  // Released logs treat an inherited marker on an unseeded header as corrupt:
  // the reader rejects the whole log instead of choosing a cut.
  if (events.some(isInheritedSeedMarker)) {
    throw new ApiError('UNSEEDED_HAS_MARKER', `${filePath}: unseeded session contains an inherited end-seed marker`)
  }
  return 0
}

function cleanText(raw, maxChars = MAX_TITLE_CHARS) {
  const collapsed = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  if (collapsed.length <= maxChars) return collapsed
  return `${collapsed.slice(0, maxChars - 1)}…`
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') parts.push(part.text)
  }
  return parts.join(' ')
}

function isHumanUserMessage(event) {
  return event.type === 'user/message'
    && isRecord(event.data)
    && event.data.role === 'user'
    && isRecord(event.data.source)
    && event.data.source.kind === 'user'
}

function extractTitle(events) {
  let explicitTitle = ''
  for (const event of events) {
    if (event.type === 'session/title' && isRecord(event.data) && typeof event.data.title === 'string') {
      const cleaned = cleanText(event.data.title)
      if (cleaned) explicitTitle = cleaned
    }
  }
  if (explicitTitle) return explicitTitle
  for (const event of events) {
    if (isHumanUserMessage(event)) {
      const text = cleanText(contentText(event.data.content))
      if (text) return text
    }
  }
  return null
}

function summarizeLog(log) {
  const { header, events, filePath, sizeBytes } = log
  let userMessages = 0
  let assistantMessages = 0
  let updatedAt = header.createdAt
  for (const event of events) {
    if (Number.isFinite(event.time) && event.time > updatedAt) updatedAt = event.time
    if (isHumanUserMessage(event)) userMessages += 1
    else if (event.type === 'assistant/message' && isRecord(event.data)
      && ((isRecord(event.data.message) && event.data.message.role === 'assistant') || event.data.role === 'assistant')) {
      assistantMessages += 1
    }
  }
  return {
    filePath,
    title: extractTitle(events),
    createdAt: header.createdAt,
    updatedAt,
    userMessages,
    assistantMessages,
    messageCount: userMessages + assistantMessages,
    sizeBytes,
    isSeeded: header.isSeeded,
    sourceId: header.id,
  }
}

/**
 * Read, decompress and validate one session log completely.
 * @param {string} filePath absolute path
 * @param {{ missingCode?: string }} [options]
 */
async function readSessionLog(filePath, options = {}) {
  const missingCode = options.missingCode ?? 'SESSION_NOT_FOUND'
  let fileStat
  try {
    fileStat = await stat(filePath)
  } catch (error) {
    throw mapFsError(error, filePath, { missing: missingCode, denied: 'READ_FAILED', failed: 'READ_FAILED' })
  }
  if (!fileStat.isFile()) throw new ApiError('NOT_FILE', filePath)
  if (fileStat.size > MAX_FILE_BYTES) {
    throw new ApiError('FILE_TOO_LARGE', `${filePath}: ${fileStat.size} bytes exceeds 64 MiB`)
  }

  let bytes
  try {
    bytes = await readFile(filePath)
  } catch (error) {
    throw mapFsError(error, filePath, { missing: missingCode, denied: 'READ_FAILED', failed: 'READ_FAILED' })
  }
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new ApiError('FILE_TOO_LARGE', `${filePath}: ${bytes.byteLength} bytes exceeds 64 MiB`)
  }

  if (/\.zstd$/i.test(filePath)) {
    try {
      bytes = zstdDecompressSync(bytes, { maxOutputLength: MAX_DECOMPRESSED_BYTES })
    } catch (error) {
      const errorCode = error && typeof error === 'object' ? error.code : undefined
      const message = describeError(error)
      if (errorCode === 'ERR_BUFFER_TOO_LARGE' || /too large|maxOutputLength|larger than/i.test(message)) {
        throw new ApiError('FILE_TOO_LARGE', `${filePath}: decompressed size exceeds 256 MiB`)
      }
      throw new ApiError('INVALID_SESSION_LOG', `${filePath}: zstd decompression failed: ${message}`)
    }
  }
  if (bytes.byteLength > MAX_DECOMPRESSED_BYTES) {
    throw new ApiError('FILE_TOO_LARGE', `${filePath}: decompressed size exceeds 256 MiB`)
  }

  const text = bytes.toString('utf8').replace(/^\uFEFF/, '')
  const lines = text.split(/\r?\n/)
  const records = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '') continue
    try {
      records.push(JSON.parse(line))
    } catch (error) {
      throw new ApiError('INVALID_SESSION_LOG', `${filePath}: line ${index + 1}: ${describeError(error)}`)
    }
  }
  if (records.length === 0) throw new ApiError('INVALID_SESSION_LOG', `${filePath}: file is empty`)

  const header = records[0]
  validateHeader(header, filePath)
  const events = records.slice(1)
  for (let index = 0; index < events.length; index += 1) validateEvent(events[index], index, filePath)

  const log = { filePath, header, events, sizeBytes: fileStat.size }
  log.summary = summarizeLog(log)
  log.inheritedEventCount = validateInheritedCut(header, events, filePath)
  return log
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

function shouldDescendInto(name) {
  if (SKIP_DIR_NAMES.has(name)) return false
  if (name.startsWith('.') && name !== '.dsh') return false
  return true
}

function compareLogCandidates(a, b) {
  if (b.version !== a.version) return b.version - a.version
  if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs
  const compressedDiff = Number(b.compressed) - Number(a.compressed)
  if (compressedDiff !== 0) return compressedDiff
  return a.name.localeCompare(b.name)
}

function bestCandidateIn(files) {
  return [...files].sort(compareLogCandidates)[0]
}

/**
 * Scan one log file or a directory tree for DSH session logs.
 * For each directory containing log files, only the best candidate is used
 * (highest format version, then newest mtime, then compressed form).
 */
async function scanSessions(inputPath) {
  const root = resolveUserPath(inputPath)
  let rootStat
  try {
    rootStat = await stat(root)
  } catch (error) {
    throw mapFsError(error, root, { missing: 'NOT_FOUND', denied: 'READ_FAILED', failed: 'READ_FAILED' })
  }

  if (rootStat.isFile()) {
    if (fileVersionFromName(basename(root)) === undefined) throw new ApiError('NOT_SESSION_LOG', root)
    const log = await readSessionLog(root)
    return { path: root, kind: 'file', sessions: [log.summary], issues: [], scannedDirectories: 0, truncated: false }
  }
  if (!rootStat.isDirectory()) throw new ApiError('NOT_DIRECTORY', root)

  const issues = []
  /** @type {Array<{ dir: string, files: Array<{ name: string, path: string, version: number, mtimeMs: number, compressed: boolean }> }>} */
  const candidatesByDir = []
  const stack = [{ dir: root, depth: 0 }]
  let scannedDirectories = 0
  let directoriesTruncated = false

  while (stack.length > 0) {
    if (scannedDirectories >= MAX_SCAN_DIRS) {
      directoriesTruncated = true
      break
    }
    const { dir, depth } = stack.pop()
    scannedDirectories += 1
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      issues.push({
        path: dir,
        title: null,
        code: 'READ_FAILED',
        detail: errorDetail(dir, error),
      })
      continue
    }

    const logFiles = []
    const subdirectories = []
    for (const entry of entries) {
      const fullPath = join(dir, entry.name)
      if (LOG_FILE_PATTERN.test(entry.name) && (entry.isFile() || entry.isSymbolicLink())) {
        try {
          const entryStat = await stat(fullPath)
          if (!entryStat.isFile()) continue
          logFiles.push({
            name: entry.name,
            path: fullPath,
            version: fileVersionFromName(entry.name) ?? 0,
            mtimeMs: entryStat.mtimeMs,
            compressed: /\.zstd$/i.test(entry.name),
          })
        } catch (error) {
          issues.push({
            path: fullPath,
            title: null,
            code: errorDetail(fullPath, error).includes('EACCES') ? 'READ_FAILED' : 'INVALID_SESSION_LOG',
            detail: errorDetail(fullPath, error),
          })
        }
      } else if (entry.isDirectory() && depth < MAX_SCAN_DEPTH && shouldDescendInto(entry.name)) {
        subdirectories.push(fullPath)
      }
    }
    if (logFiles.length > 0) candidatesByDir.push({ dir, files: logFiles })
    // Push in reverse sorted order so traversal is deterministic and roughly alphabetical.
    subdirectories.sort((a, b) => a.localeCompare(b))
    for (let index = subdirectories.length - 1; index >= 0; index -= 1) {
      stack.push({ dir: subdirectories[index], depth: depth + 1 })
    }
  }

  // Prefer directories with newer logs when the session list must be capped.
  candidatesByDir.sort((a, b) => bestCandidateIn(b.files).mtimeMs - bestCandidateIn(a.files).mtimeMs)
  const sessionsTruncated = candidatesByDir.length > MAX_SCAN_SESSIONS
  const chosenDirs = candidatesByDir.slice(0, MAX_SCAN_SESSIONS)

  const sessions = []
  for (const candidate of chosenDirs) {
    const best = bestCandidateIn(candidate.files)
    try {
      const log = await readSessionLog(best.path)
      sessions.push(log.summary)
    } catch (error) {
      const info = errorInfo(error)
      issues.push({ path: best.path, title: null, code: info.code, detail: info.detail })
    }
  }

  sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.filePath.localeCompare(b.filePath))

  if (directoriesTruncated) {
    issues.push({
      path: root,
      title: null,
      code: 'SCAN_TRUNCATED',
      detail: String(MAX_SCAN_DIRS),
    })
  }
  if (sessionsTruncated) {
    issues.push({
      path: root,
      title: null,
      code: 'SCAN_TRUNCATED_SESSIONS',
      detail: String(MAX_SCAN_SESSIONS),
    })
  }

  return {
    path: root,
    kind: 'directory',
    sessions,
    issues,
    scannedDirectories,
    truncated: directoriesTruncated || sessionsTruncated,
  }
}

// ---------------------------------------------------------------------------
// Folder browsing
// ---------------------------------------------------------------------------

async function browseFolder(inputPath) {
  const home = homeDirectory()
  const sessionsDir = dshSessionsDirectory()
  if (inputPath !== undefined && typeof inputPath !== 'string') {
    throw new ApiError('INVALID_PATH', 'path must be a string')
  }
  let raw = typeof inputPath === 'string' ? inputPath.trim() : ''
  if (raw === '') {
    raw = (await pathIsDirectory(sessionsDir)) ? sessionsDir : home
  }

  let target = resolveUserPath(raw)
  let targetStat
  try {
    targetStat = await stat(target)
  } catch (error) {
    throw mapFsError(error, target, { missing: 'NOT_FOUND', denied: 'READ_FAILED', failed: 'READ_FAILED' })
  }
  if (targetStat.isFile()) target = dirname(target)
  else if (!targetStat.isDirectory()) throw new ApiError('NOT_DIRECTORY', target)

  // Display the canonical directory when possible so the path matches the OS.
  try {
    target = await realpath(target)
  } catch {
    // Keep the resolved path when realpath is unavailable.
  }

  let entries
  try {
    entries = await readdir(target, { withFileTypes: true })
  } catch (error) {
    throw mapFsError(error, target, { missing: 'NOT_FOUND', denied: 'READ_FAILED', failed: 'READ_FAILED' })
  }

  const dirs = []
  for (const entry of entries) {
    let isDirectory = entry.isDirectory()
    if (!isDirectory && entry.isSymbolicLink()) {
      try {
        isDirectory = (await stat(join(target, entry.name))).isDirectory()
      } catch {
        isDirectory = false
      }
    }
    if (isDirectory) dirs.push({ name: entry.name, path: join(target, entry.name) })
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  const dirsTruncated = dirs.length > MAX_BROWSE_DIRS
  const visibleDirs = dirsTruncated ? dirs.slice(0, MAX_BROWSE_DIRS) : dirs

  const parentDir = dirname(target)
  const shortcuts = [
    { id: 'home', path: home, exists: await pathIsDirectory(home) },
    { id: 'sessions', path: sessionsDir, exists: await pathIsDirectory(sessionsDir) },
  ]

  return {
    path: target,
    parent: parentDir === target ? null : parentDir,
    dirs: visibleDirs,
    dirsTruncated,
    shortcuts,
    home,
  }
}

async function makeDirectory(parentInput, nameInput) {
  const name = typeof nameInput === 'string' ? nameInput.trim() : ''
  if (name === '' || name === '.' || name === '..' || name.length > 255 || /[\\/\0]/.test(name)) {
    throw new ApiError('INVALID_NAME', name === '' ? 'folder name is empty' : `invalid folder name: ${name}`)
  }
  const parent = resolveUserPath(parentInput)
  let parentStat
  try {
    parentStat = await stat(parent)
  } catch (error) {
    throw mapFsError(error, parent, { missing: 'NOT_FOUND', denied: 'READ_FAILED', failed: 'READ_FAILED' })
  }
  if (!parentStat.isDirectory()) throw new ApiError('NOT_DIRECTORY', parent)

  const target = join(parent, name)
  try {
    await mkdir(target)
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : undefined
    if (code === 'EEXIST') throw new ApiError('MKDIR_FAILED', `${target}: a file or folder with this name already exists`)
    throw new ApiError('MKDIR_FAILED', errorDetail(target, error))
  }
  const parentDir = dirname(target)
  return { path: target, parent: parentDir === target ? null : parentDir }
}

// ---------------------------------------------------------------------------
// Workspaces and import
// ---------------------------------------------------------------------------

function workspaceMainDirectory(ctx, workspace) {
  try {
    const dir = ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)
    return typeof dir === 'string' && dir.length > 0 ? dir : null
  } catch {
    return null
  }
}

function workspaceInfo(ctx, workspace) {
  return {
    workspaceId: workspace.id,
    title: workspace.title,
    mainDirectory: workspaceMainDirectory(ctx, workspace) ?? '',
    sessionCount: Array.isArray(workspace.sessionIds) ? workspace.sessionIds.length : 0,
  }
}

function listWorkspaces(ctx) {
  return ctx.workspaceRegistry.list().map(workspace => workspaceInfo(ctx, workspace))
}

/**
 * Preflight read all selected logs without writing anything. Returns the
 * metadata needed to re-read and write each log after the target workspace is
 * resolved. Holding only metadata keeps memory bounded for large logs.
 */
async function preflightSources(files) {
  const prepared = []
  const failures = []
  for (const filePath of files) {
    try {
      const fileName = basename(filePath)
      if (fileVersionFromName(fileName) === undefined) {
        throw new ApiError('NOT_SESSION_LOG', filePath)
      }
      const log = await readSessionLog(filePath)
      prepared.push({
        sourcePath: log.filePath,
        title: log.summary.title,
        summary: log.summary,
      })
    } catch (error) {
      const info = errorInfo(error)
      failures.push({
        path: filePath,
        title: null,
        code: info.code,
        detail: info.detail,
      })
    }
  }
  return { prepared, failures }
}

function buildCopyHeader(sourceHeader, targetDir) {
  const header = {
    version: SESSION_FORMAT_VERSION,
    id: randomUUID(),
    createdAt: sourceHeader.createdAt,
    cwd: targetDir,
    isSeeded: sourceHeader.isSeeded,
  }
  if (typeof sourceHeader.agentPreset === 'string' && sourceHeader.agentPreset.length > 0) {
    header.agentPreset = sourceHeader.agentPreset
  }
  // parentSession, origin and delegationDepth are intentionally dropped so
  // every imported copy is an ordinary top-level session in its workspace.
  return header
}

async function resolveExistingWorkspace(ctx, workspaceId) {
  if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
    throw new ApiError('WORKSPACE_NOT_FOUND', 'workspaceId must be a non-empty string')
  }
  const workspace = ctx.workspaceRegistry.get(workspaceId)
  if (!workspace) throw new ApiError('WORKSPACE_NOT_FOUND', workspaceId)
  const dir = workspaceMainDirectory(ctx, workspace)
  if (!dir) throw new ApiError('WORKSPACE_DIR_MISSING', `workspace ${workspaceId} has no main directory`)
  let dirStat
  try {
    dirStat = await stat(dir)
  } catch (error) {
    throw new ApiError('WORKSPACE_DIR_MISSING', errorDetail(dir, error))
  }
  if (!dirStat.isDirectory()) throw new ApiError('WORKSPACE_DIR_MISSING', dir)
  return { workspace, directory: dir, createdByImport: false }
}

async function resolveNewWorkspace(ctx, pathInput, titleInput) {
  if (typeof pathInput !== 'string' || pathInput.trim() === '') {
    throw new ApiError('WORKSPACE_DIR_MISSING', 'a directory is required for a new workspace')
  }
  const target = resolveUserPath(pathInput)
  let targetStat
  try {
    targetStat = await stat(target)
  } catch (error) {
    throw new ApiError('WORKSPACE_DIR_MISSING', errorDetail(target, error))
  }
  if (!targetStat.isDirectory()) throw new ApiError('WORKSPACE_DIR_MISSING', `${target} is not a directory`)

  const title = typeof titleInput === 'string' && titleInput.trim().length > 0
    ? titleInput.trim().slice(0, 120)
    : undefined
  let existingIds
  try {
    existingIds = new Set(ctx.workspaceRegistry.list().map(workspace => workspace.id))
  } catch (error) {
    throw new ApiError('WORKSPACE_FAILED', describeError(error))
  }
  let workspace
  try {
    workspace = await ctx.workspaceRegistry.create(target, title)
  } catch (error) {
    throw new ApiError('WORKSPACE_FAILED', describeError(error))
  }
  const directory = workspaceMainDirectory(ctx, workspace) ?? target
  return {
    workspace,
    directory,
    createdByImport: !existingIds.has(workspace.id),
  }
}

/**
 * Import selected logs. All logs pass structural preflight before any
 * workspace or session is written. Logs are then re-read one at a time so a
 * large batch never holds more than one parsed event log in memory.
 */
async function importSessions(ctx, body) {
  if (!Array.isArray(body.files)) throw new ApiError('BAD_REQUEST', 'files must be an array')
  const rawFiles = body.files
  if (rawFiles.length === 0) throw new ApiError('NO_FILES', 'no files were selected')
  if (rawFiles.length > MAX_IMPORT_FILES) {
    throw new ApiError('TOO_MANY_FILES', `${rawFiles.length} files selected; the limit is ${MAX_IMPORT_FILES}`)
  }
  const files = []
  const seen = new Set()
  for (const value of rawFiles) {
    if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) {
      throw new ApiError('BAD_REQUEST', 'every selected file must be a non-empty path string')
    }
    const absolute = resolveUserPath(value)
    if (!seen.has(absolute)) {
      seen.add(absolute)
      files.push(absolute)
    }
  }

  const mode = body.mode
  if (mode !== 'existing' && mode !== 'new') throw new ApiError('BAD_REQUEST', "mode must be 'existing' or 'new'")

  // Preflight: no workspace or session writes before every selected log has
  // been read and structurally validated.
  const { prepared, failures } = await preflightSources(files)
  if (prepared.length === 0) {
    throw new ApiError('IMPORT_FAILED', 'no selected log passed validation', { failures })
  }

  // Resolve the target workspace (create it only for new-workspace imports).
  const target = mode === 'existing'
    ? await resolveExistingWorkspace(ctx, body.workspaceId)
    : await resolveNewWorkspace(ctx, body.path, body.title)

  const workspace = target.workspace
  const targetDir = target.directory
  const imported = []

  for (const item of prepared) {
    let sourceLog
    let id
    try {
      // Re-read right before writing so the compressed buffer and event array
      // stay alive for only one session at a time.
      sourceLog = await readSessionLog(item.sourcePath)
      const inheritedEventCount = validateInheritedCut(sourceLog.header, sourceLog.events, item.sourcePath)
      const header = buildCopyHeader(sourceLog.header, targetDir)
      id = header.id
      const options = { seed: sourceLog.events }
      if (header.isSeeded) options.inheritedEventCount = inheritedEventCount
      const data = await ctx.sessionData.create(header, options)
      const handle = await ctx.agents.createFromData(data)
      try {
        await handle.dispose()
      } catch (error) {
        ctx.logger.warn('dsh-session-import: disposing imported session handle failed', error)
      }
    } catch (error) {
      const info = errorInfo(error)
      failures.push({
        path: item.sourcePath,
        title: item.title,
        code: info.code === 'INTERNAL' ? 'IMPORT_FAILED' : info.code,
        detail: info.detail || info.message,
      })
      continue
    }

    try {
      await workspace.attachSession(id)
    } catch (error) {
      failures.push({
        path: item.sourcePath,
        title: item.title,
        code: 'ATTACH_FAILED',
        detail: `session ${id} was stored but could not be attached: ${describeError(error)}`,
        sessionId: id,
      })
      continue
    }

    imported.push({
      sessionId: id,
      sourcePath: item.sourcePath,
      title: item.title,
    })
  }

  return {
    workspace: {
      workspaceId: workspace.id,
      title: workspace.title,
      mainDirectory: targetDir,
      createdByImport: target.createdByImport,
    },
    sessions: imported,
    failures,
    importedCount: imported.length,
    failedCount: failures.length,
  }
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

async function readJsonBody(request) {
  const contentType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (contentType !== 'application/json') {
    throw new ApiError('BAD_REQUEST', 'content-type must be application/json')
  }
  let body
  try {
    body = await request.json()
  } catch (error) {
    throw new ApiError('BAD_REQUEST', `invalid JSON body: ${describeError(error)}`)
  }
  if (!isRecord(body)) throw new ApiError('BAD_REQUEST', 'request body must be a JSON object')
  return body
}

function createRoute(ctx, handler) {
  return async (request) => {
    try {
      const body = await readJsonBody(request)
      const payload = await handler(body)
      return jsonResponse({ ok: true, ...payload })
    } catch (error) {
      if (!(error instanceof ApiError)) {
        ctx.logger.error('dsh-session-import: request failed', error)
      }
      return jsonResponse({ ok: false, error: errorInfo(error) }, error instanceof ApiError ? error.status : 500)
    }
  }
}

/**
 * Register the Host routes.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const routes = [
    ['/browse', body => browseFolder(body.path)],
    ['/scan', async (body) => {
      if (typeof body.path !== 'string' || body.path.trim() === '') throw new ApiError('INVALID_PATH', 'path is required')
      return scanSessions(body.path)
    }],
    ['/workspaces', async () => ({ items: listWorkspaces(ctx) })],
    ['/mkdir', async (body) => makeDirectory(body.parent, body.name)],
    ['/import', body => importSessions(ctx, body)],
  ]

  for (const [suffix, handler] of routes) {
    ctx.effect(
      () => ctx.connection.fetch.register({
        path: `${API_PREFIX}${suffix}`,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: createRoute(ctx, handler),
      }),
      `dsh-session-import: ${suffix} route`,
    )
  }
}
