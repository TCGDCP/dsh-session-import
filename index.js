/**
 * dsh-session-import — Host half.
 *
 * Registers owner-only bridge routes under `/api/dsh-session-import/*` for
 * browsing local folders, scanning DSH session logs in folders or exported
 * session-log ZIPs, listing workspaces, making a folder, and importing selected
 * logs as new session copies.
 *
 * Only Node built-ins and DSH services injected through the plugin context are
 * used; this package has no npm dependencies.
 *
 * @module dsh-session-import
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { inflateRawSync, zstdDecompressSync } from 'node:zlib'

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
const MAX_BROWSE_FILES = 500
const MAX_TITLE_CHARS = 100
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
const MAX_ARCHIVE_ENTRIES = 10000
const MAX_ARCHIVE_ENTRY_BYTES = 256 * 1024 * 1024
const MAX_ARCHIVE_TOTAL_BYTES = 1024 * 1024 * 1024
const MAX_ARCHIVE_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024
const MAX_ATTACHMENT_WARNINGS = 200
const LOG_FILE_PATTERN = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/i
const SUBAGENT_LOG_PATH_PATTERN = /^subagents\/([^/]+)\/(session(?:\.v(\d+))?\.jsonl(?:\.zstd)?)$/i
const IMAGE_MEDIA_EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}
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

  return parseSessionLogBytes(bytes, filePath, fileStat.size)
}

/**
 * Parse and validate one decoded JSONL session log independent of where its
 * bytes came from (a local file or a ZIP entry).
 * @param {Buffer | Uint8Array} bytes decoded JSONL bytes
 * @param {string} filePath display/diagnostic path or archive entry path
 * @param {number} sizeBytes logical uncompressed size reported in summaries
 */
function parseSessionLogBytes(bytes, filePath, sizeBytes) {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8').replace(/^\uFEFF/, '')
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

  const log = { filePath, header, events, sizeBytes }
  log.summary = summarizeLog(log)
  log.inheritedEventCount = validateInheritedCut(header, events, filePath)
  return log
}

/**
 * Decode one archive entry holding a session log. Export ZIP entries are
 * canonical JSONL; a `.zstd` entry is decompressed with the same limit as a
 * local compressed log.
 */
function parseArchiveSessionEntry(entryName, bytes, options = {}) {
  let decoded = bytes
  if (/\.zstd$/i.test(entryName)) {
    try {
      decoded = zstdDecompressSync(bytes, { maxOutputLength: MAX_DECOMPRESSED_BYTES })
    } catch (error) {
      const errorCode = error && typeof error === 'object' ? error.code : undefined
      const message = describeError(error)
      if (errorCode === 'ERR_BUFFER_TOO_LARGE' || /too large|maxOutputLength|larger than/i.test(message)) {
        throw new ApiError('ARCHIVE_TOO_LARGE', `${entryName}: decompressed size exceeds 256 MiB`)
      }
      throw new ApiError('INVALID_SESSION_LOG', `${entryName}: zstd decompression failed: ${message}`)
    }
  }
  const log = parseSessionLogBytes(decoded, entryName, options.sizeBytes ?? bytes.byteLength)
  log.entryName = entryName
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
// ZIP archive reading (DSH "Download session log" exports)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1)
    }
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes) {
  let crc = 0xffffffff
  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function archivePath(root, entryName) {
  return `${root}!/${entryName}`
}

function readUInt64LE(buffer, offset, targetPath, label) {
  const value = buffer.readBigUInt64LE(offset)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ApiError('UNSUPPORTED_ARCHIVE', `${targetPath}: ${label} is too large`)
  }
  return Number(value)
}

async function readExactly(handle, length, position, targetPath) {
  if (length === 0) return Buffer.alloc(0)
  const buffer = Buffer.allocUnsafe(length)
  let filled = 0
  while (filled < length) {
    let bytesRead
    try {
      ({ bytesRead } = await handle.read(buffer, filled, length - filled, position + filled))
    } catch (error) {
      throw mapFsError(error, targetPath, { denied: 'READ_FAILED', failed: 'READ_FAILED' })
    }
    if (bytesRead === 0) throw new ApiError('INVALID_ARCHIVE', `${targetPath}: unexpected end of file`)
    filled += bytesRead
  }
  return buffer
}

function isUnsafeArchiveEntryName(name) {
  if (typeof name !== 'string' || name.length === 0) return true
  if (name.includes('\0') || name.includes('\\')) return true
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return true
  const trimmed = name.endsWith('/') ? name.slice(0, -1) : name
  if (trimmed === '') return true
  return trimmed.split('/').some(part => part === '' || part === '.' || part === '..')
}

function parseZip64Extra(extra, entry, targetPath) {
  let offset = 0
  while (offset < extra.length) {
    if (offset + 4 > extra.length) throw new ApiError('INVALID_ARCHIVE', `${targetPath}: truncated extra field`)
    const id = extra.readUInt16LE(offset)
    const size = extra.readUInt16LE(offset + 2)
    offset += 4
    if (offset + size > extra.length) throw new ApiError('INVALID_ARCHIVE', `${targetPath}: truncated extra field`)
    if (id === 0x0001) {
      let cursor = offset
      const end = offset + size
      const take64 = (label) => {
        if (cursor + 8 > end) throw new ApiError('INVALID_ARCHIVE', `${targetPath}: truncated ZIP64 extra field`)
        const value = readUInt64LE(extra, cursor, targetPath, label)
        cursor += 8
        return value
      }
      if (entry.uncompressedSize === 0xffffffff) entry.uncompressedSize = take64('uncompressed size')
      if (entry.compressedSize === 0xffffffff) entry.compressedSize = take64('compressed size')
      if (entry.localHeaderOffset === 0xffffffff) entry.localHeaderOffset = take64('local header offset')
    }
    offset += size
  }
}

function parseCentralDirectory(buffer, entryCount, targetPath) {
  const entries = new Map()
  const entryList = []
  const unsafeEntries = []
  let offset = 0
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > buffer.length) throw new ApiError('INVALID_ARCHIVE', `${targetPath}: truncated central directory`)
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new ApiError('INVALID_ARCHIVE', `${targetPath}: invalid central directory entry ${index}`)
    }
    const flags = buffer.readUInt16LE(offset + 8)
    const method = buffer.readUInt16LE(offset + 10)
    const crc = buffer.readUInt32LE(offset + 16)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const diskStart = buffer.readUInt16LE(offset + 34)
    const localHeaderOffset = buffer.readUInt32LE(offset + 42)
    const recordEnd = offset + 46 + nameLength + extraLength + commentLength
    if (recordEnd > buffer.length) throw new ApiError('INVALID_ARCHIVE', `${targetPath}: truncated central directory entry ${index}`)
    const nameBytes = buffer.subarray(offset + 46, offset + 46 + nameLength)
    const name = nameBytes.toString('utf8')
    const extra = buffer.subarray(offset + 46 + nameLength, offset + 46 + nameLength + extraLength)
    const entry = { name, flags, method, crc32: crc, compressedSize, uncompressedSize, localHeaderOffset }
    if (entry.compressedSize === 0xffffffff || entry.uncompressedSize === 0xffffffff
      || entry.localHeaderOffset === 0xffffffff || diskStart === 0xffff) {
      parseZip64Extra(extra, entry, targetPath)
    }
    if (diskStart !== 0 && diskStart !== 0xffff) {
      throw new ApiError('UNSUPPORTED_ARCHIVE', `${targetPath}: multi-disk archives are not supported`)
    }
    if (!Number.isSafeInteger(entry.compressedSize) || !Number.isSafeInteger(entry.uncompressedSize)
      || !Number.isSafeInteger(entry.localHeaderOffset)) {
      throw new ApiError('UNSUPPORTED_ARCHIVE', `${targetPath}: entry sizes are out of range`)
    }
    if (isUnsafeArchiveEntryName(name)) {
      unsafeEntries.push(name)
      offset = recordEnd
      continue
    }
    if (name.endsWith('/')) {
      offset = recordEnd
      continue
    }
    if (entries.has(name)) throw new ApiError('INVALID_ARCHIVE', `${targetPath}: duplicate entry "${name}"`)
    entries.set(name, entry)
    entryList.push(entry)
    offset = recordEnd
  }
  return { entries, entryList, unsafeEntries }
}

async function parseZipArchive(handle, filePath, fileSize) {
  if (fileSize < 22) throw new ApiError('INVALID_ARCHIVE', `${filePath}: file is too small to be a ZIP archive`)
  const tailLength = Math.min(fileSize, 22 + 0xffff)
  const tailStart = fileSize - tailLength
  const tail = await readExactly(handle, tailLength, tailStart, filePath)
  let eocdIndex = -1
  for (let index = tail.length - 22; index >= 0; index -= 1) {
    if (tail.readUInt32LE(index) === 0x06054b50) {
      const commentLength = tail.readUInt16LE(index + 20)
      if (index + 22 + commentLength === tail.length) {
        eocdIndex = index
        break
      }
    }
  }
  if (eocdIndex < 0) throw new ApiError('INVALID_ARCHIVE', `${filePath}: ZIP end record was not found`)
  const diskNumber = tail.readUInt16LE(eocdIndex + 4)
  const centralDisk = tail.readUInt16LE(eocdIndex + 6)
  const entriesOnDisk = tail.readUInt16LE(eocdIndex + 8)
  let totalEntries = tail.readUInt16LE(eocdIndex + 10)
  let centralSize = tail.readUInt32LE(eocdIndex + 12)
  let centralOffset = tail.readUInt32LE(eocdIndex + 16)
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new ApiError('UNSUPPORTED_ARCHIVE', `${filePath}: multi-disk ZIP archives are not supported`)
  }
  const needsZip64 = totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff
  if (needsZip64) {
    const locatorOffset = tailStart + eocdIndex - 20
    if (locatorOffset < 0) throw new ApiError('INVALID_ARCHIVE', `${filePath}: missing ZIP64 locator`)
    const locator = await readExactly(handle, 20, locatorOffset, filePath)
    if (locator.readUInt32LE(0) !== 0x07064b50) throw new ApiError('INVALID_ARCHIVE', `${filePath}: missing ZIP64 locator`)
    const zip64Disk = locator.readUInt32LE(4)
    const zip64Offset = readUInt64LE(locator, 8, filePath, 'ZIP64 end record offset')
    if (zip64Disk !== 0) throw new ApiError('UNSUPPORTED_ARCHIVE', `${filePath}: multi-disk ZIP archives are not supported`)
    if (zip64Offset + 56 > fileSize) throw new ApiError('INVALID_ARCHIVE', `${filePath}: truncated ZIP64 end record`)
    const zip64 = await readExactly(handle, 56, zip64Offset, filePath)
    if (zip64.readUInt32LE(0) !== 0x06064b50) throw new ApiError('INVALID_ARCHIVE', `${filePath}: invalid ZIP64 end record`)
    if (zip64.readUInt32LE(16) !== 0 || zip64.readUInt32LE(20) !== 0) {
      throw new ApiError('UNSUPPORTED_ARCHIVE', `${filePath}: multi-disk ZIP archives are not supported`)
    }
    const zip64EntriesDisk = readUInt64LE(zip64, 24, filePath, 'entry count')
    totalEntries = readUInt64LE(zip64, 32, filePath, 'entry count')
    if (zip64EntriesDisk !== totalEntries) {
      throw new ApiError('UNSUPPORTED_ARCHIVE', `${filePath}: multi-disk ZIP archives are not supported`)
    }
    centralSize = readUInt64LE(zip64, 40, filePath, 'central directory size')
    centralOffset = readUInt64LE(zip64, 48, filePath, 'central directory offset')
  }
  if (totalEntries > MAX_ARCHIVE_ENTRIES) {
    throw new ApiError('ARCHIVE_TOO_MANY_ENTRIES', `${filePath}: ${totalEntries} entries exceeds ${MAX_ARCHIVE_ENTRIES}`)
  }
  if (centralSize > MAX_ARCHIVE_CENTRAL_DIRECTORY_BYTES) {
    throw new ApiError('ARCHIVE_TOO_LARGE', `${filePath}: central directory exceeds 64 MiB`)
  }
  if (centralOffset + centralSize > fileSize) {
    throw new ApiError('INVALID_ARCHIVE', `${filePath}: central directory lies outside the file`)
  }
  const central = await readExactly(handle, centralSize, centralOffset, filePath)
  const parsed = parseCentralDirectory(central, totalEntries, filePath)
  return {
    entries: parsed.entries,
    entryList: parsed.entryList,
    unsafeEntries: parsed.unsafeEntries,
    totalEntries,
  }
}

async function openZipArchive(filePath) {
  let fileStat
  try {
    fileStat = await stat(filePath)
  } catch (error) {
    throw mapFsError(error, filePath, { missing: 'NOT_FOUND', denied: 'READ_FAILED', failed: 'READ_FAILED' })
  }
  if (!fileStat.isFile()) throw new ApiError('NOT_FILE', filePath)
  if (fileStat.size > MAX_ARCHIVE_BYTES) {
    throw new ApiError('ARCHIVE_TOO_LARGE', `${filePath}: ${fileStat.size} bytes exceeds 512 MiB`)
  }
  let handle
  try {
    handle = await open(filePath, 'r')
  } catch (error) {
    throw mapFsError(error, filePath, { missing: 'NOT_FOUND', denied: 'READ_FAILED', failed: 'READ_FAILED' })
  }
  let parsed
  try {
    parsed = await parseZipArchive(handle, filePath, fileStat.size)
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
  const fileSize = fileStat.size
  let totalReadBytes = 0
  // The same archive handle is used for preflight and import, so each entry
  // must only count once toward the total-decompressed-bytes budget.
  const countedEntries = new Set()
  const entries = parsed.entries
  return {
    path: filePath,
    sizeBytes: fileSize,
    entries,
    entryList: parsed.entryList,
    unsafeEntries: parsed.unsafeEntries,
    totalEntries: parsed.totalEntries,
    async readEntry(entry, options = {}) {
      const limit = options.maxBytes ?? MAX_ARCHIVE_ENTRY_BYTES
      const target = archivePath(filePath, entry.name)
      if (entry.flags & 0x0001 || entry.flags & 0x0040 || entry.flags & 0x2000) {
        throw new ApiError('UNSUPPORTED_ARCHIVE', `${target}: encrypted ZIP entries are not supported`)
      }
      if (entry.method !== 0 && entry.method !== 8) {
        throw new ApiError('UNSUPPORTED_ARCHIVE', `${target}: unsupported compression method ${entry.method}`)
      }
      if (entry.uncompressedSize > limit) {
        throw new ApiError('ARCHIVE_TOO_LARGE', `${target}: uncompressed size ${entry.uncompressedSize} exceeds ${limit} bytes`)
      }
      if (entry.compressedSize > MAX_ARCHIVE_ENTRY_BYTES) {
        throw new ApiError('ARCHIVE_TOO_LARGE', `${target}: compressed size exceeds ${MAX_ARCHIVE_ENTRY_BYTES} bytes`)
      }
      const alreadyCounted = countedEntries.has(entry.name)
      if (!alreadyCounted && totalReadBytes + entry.uncompressedSize > MAX_ARCHIVE_TOTAL_BYTES) {
        throw new ApiError('ARCHIVE_TOO_LARGE', `${target}: total decompressed archive data exceeds 1 GiB`)
      }
      if (entry.localHeaderOffset + 30 > fileSize) {
        throw new ApiError('INVALID_ARCHIVE', `${target}: local header lies outside the file`)
      }
      const local = await readExactly(handle, 30, entry.localHeaderOffset, target)
      if (local.readUInt32LE(0) !== 0x04034b50) {
        throw new ApiError('INVALID_ARCHIVE', `${target}: invalid local header`)
      }
      const localNameLength = local.readUInt16LE(26)
      const localExtraLength = local.readUInt16LE(28)
      const dataOffset = entry.localHeaderOffset + 30 + localNameLength + localExtraLength
      if (dataOffset + entry.compressedSize > fileSize) {
        throw new ApiError('INVALID_ARCHIVE', `${target}: entry data lies outside the file`)
      }
      const compressed = await readExactly(handle, entry.compressedSize, dataOffset, target)
      let data
      if (entry.method === 0) {
        if (entry.compressedSize !== entry.uncompressedSize) {
          throw new ApiError('ARCHIVE_ENTRY_CORRUPT', `${target}: stored entry size mismatch`)
        }
        data = compressed
      } else {
        if (entry.compressedSize === 0 && entry.uncompressedSize > 0) {
          throw new ApiError('ARCHIVE_ENTRY_CORRUPT', `${target}: compressed entry is empty`)
        }
        const maxOutputLength = Math.max(1, Math.min(limit, entry.uncompressedSize))
        try {
          data = inflateRawSync(compressed, { maxOutputLength })
        } catch (error) {
          const errorCode = error && typeof error === 'object' ? error.code : undefined
          const message = describeError(error)
          if (errorCode === 'ERR_BUFFER_TOO_LARGE' || /too large|maxOutputLength|larger than/i.test(message)) {
            throw new ApiError('ARCHIVE_ENTRY_CORRUPT', `${target}: decompressed size exceeds declared entry size`)
          }
          throw new ApiError('ARCHIVE_ENTRY_CORRUPT', `${target}: DEFLATE decompression failed: ${message}`)
        }
        if (data.byteLength !== entry.uncompressedSize) {
          throw new ApiError('ARCHIVE_ENTRY_CORRUPT', `${target}: decompressed size does not match the central directory`)
        }
      }
      if (crc32(data) !== entry.crc32) {
        throw new ApiError('ARCHIVE_ENTRY_CORRUPT', `${target}: CRC32 checksum mismatch`)
      }
      if (!alreadyCounted) {
        countedEntries.add(entry.name)
        totalReadBytes += data.byteLength
      }
      return data
    },
    async close() {
      await handle.close().catch(() => {})
    },
  }
}

function classifyLogEntryName(name) {
  if (LOG_FILE_PATTERN.test(name)) return { isSubagent: false }
  if (SUBAGENT_LOG_PATH_PATTERN.test(name)) return { isSubagent: true }
  return null
}

// ---------------------------------------------------------------------------
// Attachment references carried by exported session logs
// ---------------------------------------------------------------------------

function collectAttachmentRefs(content, images, files) {
  if (!Array.isArray(content)) return
  for (const value of content) {
    if (!isRecord(value)) continue
    if (value.type === 'image' && isRecord(value.attachment)) {
      const ref = value.attachment
      if (typeof ref.attachmentId === 'string' && ref.attachmentId.length > 0) {
        images.set(ref.attachmentId, ref)
      }
    }
    if (value.type === 'file' && isRecord(value.attachment)) {
      const ref = value.attachment
      if (typeof ref.attachmentId === 'string' && ref.attachmentId.length > 0 && typeof ref.name === 'string') {
        files.set(`${ref.attachmentId}\u0000${ref.name}`, ref)
      }
    }
  }
}

function collectEventAttachmentRefs(event, images, files) {
  if (!isRecord(event) || !isRecord(event.data)) return
  const data = event.data
  const messageContent = isRecord(data.message) ? data.message.content : undefined
  switch (event.type) {
    case 'user/message':
    case 'tool/ptc-dispatch':
      collectAttachmentRefs(data.content, images, files)
      return
    case 'system/message':
    case 'developer/message':
    case 'tool/result':
    case 'team/message/queued':
      collectAttachmentRefs(messageContent, images, files)
      return
    case 'agent/inbox/spliced': {
      if (!Array.isArray(data.inserted)) return
      for (const message of data.inserted) {
        if (isRecord(message)) collectAttachmentRefs(message.content, images, files)
      }
      return
    }
    case 'compaction/summary':
      collectAttachmentRefs(data.summary, images, files)
      collectAttachmentRefs(data.rawOutput, images, files)
      return
    case 'assistant/message':
      collectAttachmentRefs(messageContent, images, files)
      break
    case 'assistant/attempt':
      break
    default:
      return
  }
  if (Array.isArray(data.stream)) {
    for (const record of data.stream) {
      if (isRecord(record) && record.type === 'chunk' && isRecord(record.chunk) && record.chunk.type === 'block-end') {
        collectAttachmentRefs([record.chunk.block], images, files)
      }
    }
  }
}

function attachmentRefsForLog(log) {
  const images = new Map()
  const files = new Map()
  for (const event of log.events) collectEventAttachmentRefs(event, images, files)
  return { images, files }
}

function mergeAttachmentRefs(target, source) {
  for (const [id, ref] of source.images) target.images.set(id, ref)
  for (const [key, ref] of source.files) target.files.set(key, ref)
}

function imageAttachmentEntryPath(ref) {
  if (!isRecord(ref) || typeof ref.attachmentId !== 'string') return null
  const extension = IMAGE_MEDIA_EXTENSIONS[ref.mediaType]
  if (extension === undefined) return null
  return `media/${ref.attachmentId}.${extension}`
}

function fileAttachmentEntryPath(ref) {
  if (!isRecord(ref) || typeof ref.attachmentId !== 'string' || typeof ref.name !== 'string') return null
  const digest = ref.attachmentId.replace(/^sha256:/u, '')
  const name = ref.name.replace(/[\\/\u0000-\u001f\u007f]/gu, '_')
  const safeName = name === '.' || name === '..' || name === '' ? 'file' : name
  return `files/${digest.slice(0, 2)}/${digest}/${safeName}`
}

function summarizeArchiveAttachments(archive, refs) {
  let missing = 0
  for (const ref of refs.images.values()) {
    const entryPath = imageAttachmentEntryPath(ref)
    if (!entryPath || !archive.entries.has(entryPath)) missing += 1
  }
  for (const ref of refs.files.values()) {
    const entryPath = fileAttachmentEntryPath(ref)
    if (!entryPath || !archive.entries.has(entryPath)) missing += 1
  }
  return { images: refs.images.size, files: refs.files.size, missing }
}

function attachmentServiceOf(ctx) {
  try {
    if (typeof ctx.get === 'function') return ctx.get('attachments')
    return ctx.attachments
  } catch {
    return undefined
  }
}

const SHA256_ATTACHMENT_ID_PATTERN = /^sha256:[0-9a-f]{64}$/

async function restoreArchiveAttachments(ctx, archive, refs) {
  const total = refs.images.size + refs.files.size
  const summary = {
    imagesRestored: 0,
    filesRestored: 0,
    missing: 0,
    failed: 0,
    total,
    unavailable: false,
    warningsTruncated: 0,
  }
  const warnings = []
  if (total === 0) return { summary, warnings }
  let omitted = 0
  const warn = (warning) => {
    if (warnings.length < MAX_ATTACHMENT_WARNINGS) warnings.push(warning)
    else omitted += 1
  }
  const attachments = attachmentServiceOf(ctx)
  if (!attachments || typeof attachments.saveImage !== 'function' || typeof attachments.saveFile !== 'function') {
    summary.unavailable = true
    warn({ code: 'ATTACHMENTS_UNAVAILABLE', path: null, detail: String(total) })
    return { summary, warnings }
  }
  for (const ref of refs.images.values()) {
    const entryPath = imageAttachmentEntryPath(ref)
    if (!entryPath) {
      summary.failed += 1
      warn({ code: 'ATTACHMENT_CORRUPT', path: String(ref.attachmentId ?? ''), detail: 'invalid image attachment reference' })
      continue
    }
    const entry = archive.entries.get(entryPath)
    if (!entry) {
      summary.missing += 1
      warn({ code: 'ATTACHMENT_MISSING', path: entryPath, detail: String(ref.attachmentId) })
      continue
    }
    try {
      if (!SHA256_ATTACHMENT_ID_PATTERN.test(String(ref.attachmentId))) {
        throw new ApiError('ATTACHMENT_CORRUPT', `${entryPath}: invalid attachment id`)
      }
      const bytes = await archive.readEntry(entry, { maxBytes: MAX_ARCHIVE_ENTRY_BYTES })
      if (sha256Hex(bytes) !== ref.attachmentId.slice(7)) {
        throw new ApiError('ATTACHMENT_CORRUPT', `${entryPath}: digest does not match the attachment id`)
      }
      if (Number.isSafeInteger(ref.bytes) && bytes.byteLength !== ref.bytes) {
        throw new ApiError('ATTACHMENT_CORRUPT', `${entryPath}: byte length does not match the attachment reference`)
      }
      const input = { data: bytes, mediaType: ref.mediaType }
      if (typeof ref.name === 'string' && ref.name.length > 0) input.name = ref.name
      const saved = await attachments.saveImage(input)
      const savedId = saved && typeof saved.attachmentId === 'string' ? saved.attachmentId : ''
      if (savedId !== ref.attachmentId) {
        summary.failed += 1
        warn({
          code: 'ATTACHMENT_ID_MISMATCH',
          path: entryPath,
          detail: `expected ${ref.attachmentId}, stored ${savedId || '(missing id)'}`,
        })
        continue
      }
      summary.imagesRestored += 1
    } catch (error) {
      summary.failed += 1
      const info = error instanceof ApiError ? errorInfo(error) : { code: 'ATTACHMENT_RESTORE_FAILED', detail: describeError(error) }
      warn({
        code: info.code === 'ATTACHMENT_CORRUPT' ? 'ATTACHMENT_CORRUPT' : 'ATTACHMENT_RESTORE_FAILED',
        path: entryPath,
        detail: info.detail || info.message || '',
      })
    }
  }
  for (const ref of refs.files.values()) {
    const entryPath = fileAttachmentEntryPath(ref)
    if (!entryPath) {
      summary.failed += 1
      warn({ code: 'ATTACHMENT_CORRUPT', path: String(ref.attachmentId ?? ''), detail: 'invalid file attachment reference' })
      continue
    }
    const entry = archive.entries.get(entryPath)
    if (!entry) {
      summary.missing += 1
      warn({ code: 'ATTACHMENT_MISSING', path: entryPath, detail: `${String(ref.attachmentId)} (${String(ref.name)})` })
      continue
    }
    try {
      if (!SHA256_ATTACHMENT_ID_PATTERN.test(String(ref.attachmentId))) {
        throw new ApiError('ATTACHMENT_CORRUPT', `${entryPath}: invalid attachment id`)
      }
      const bytes = await archive.readEntry(entry, { maxBytes: MAX_ARCHIVE_ENTRY_BYTES })
      if (sha256Hex(bytes) !== ref.attachmentId.slice(7)) {
        throw new ApiError('ATTACHMENT_CORRUPT', `${entryPath}: digest does not match the attachment id`)
      }
      if (Number.isSafeInteger(ref.bytes) && bytes.byteLength !== ref.bytes) {
        throw new ApiError('ATTACHMENT_CORRUPT', `${entryPath}: byte length does not match the attachment reference`)
      }
      const saved = await attachments.saveFile({ data: bytes, name: ref.name })
      const savedId = saved && typeof saved.attachmentId === 'string' ? saved.attachmentId : ''
      if (savedId !== ref.attachmentId) {
        summary.failed += 1
        warn({
          code: 'ATTACHMENT_ID_MISMATCH',
          path: entryPath,
          detail: `expected ${ref.attachmentId}, stored ${savedId || '(missing id)'}`,
        })
        continue
      }
      if (saved && typeof saved.name === 'string' && saved.name !== ref.name) {
        summary.failed += 1
        warn({
          code: 'ATTACHMENT_ID_MISMATCH',
          path: entryPath,
          detail: `expected file name ${ref.name}, stored ${saved.name}`,
        })
        continue
      }
      summary.filesRestored += 1
    } catch (error) {
      summary.failed += 1
      const info = error instanceof ApiError ? errorInfo(error) : { code: 'ATTACHMENT_RESTORE_FAILED', detail: describeError(error) }
      warn({
        code: info.code === 'ATTACHMENT_CORRUPT' ? 'ATTACHMENT_CORRUPT' : 'ATTACHMENT_RESTORE_FAILED',
        path: entryPath,
        detail: info.detail || info.message || '',
      })
    }
  }
  summary.warningsTruncated = omitted
  return { summary, warnings }
}

async function scanArchive(inputPath) {
  const root = resolveUserPath(inputPath)
  const archive = await openZipArchive(root)
  try {
    const issues = []
    for (const name of archive.unsafeEntries.slice(0, 200)) {
      issues.push({ path: name, title: null, code: 'ARCHIVE_UNSAFE_ENTRY', detail: '' })
    }
    if (archive.unsafeEntries.length > 200) {
      issues.push({
        path: root,
        title: null,
        code: 'ARCHIVE_UNSAFE_ENTRY',
        detail: `${archive.unsafeEntries.length} unsafe entries were skipped`,
      })
    }
    const logEntries = archive.entryList.filter(entry => classifyLogEntryName(entry.name) !== null)
    const truncated = logEntries.length > MAX_SCAN_SESSIONS
    const sessions = []
    for (const entry of logEntries.slice(0, MAX_SCAN_SESSIONS)) {
      const classification = classifyLogEntryName(entry.name)
      try {
        const bytes = await archive.readEntry(entry, { maxBytes: MAX_FILE_BYTES })
        const log = parseArchiveSessionEntry(entry.name, bytes, { sizeBytes: entry.uncompressedSize })
        const refs = attachmentRefsForLog(log)
        const attachments = summarizeArchiveAttachments(archive, refs)
        sessions.push({
          ...log.summary,
          isSubagent: classification.isSubagent,
          attachments,
          entryPath: entry.name,
        })
      } catch (error) {
        const info = errorInfo(error)
        issues.push({ path: entry.name, title: null, code: info.code, detail: info.detail })
      }
    }
    sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.filePath.localeCompare(b.filePath))
    if (truncated) {
      issues.push({
        path: root,
        title: null,
        code: 'SCAN_TRUNCATED_SESSIONS',
        detail: String(MAX_SCAN_SESSIONS),
      })
    }
    return {
      path: root,
      kind: 'archive',
      sessions,
      issues,
      truncated,
      archive: {
        sizeBytes: archive.sizeBytes,
        entryCount: archive.totalEntries,
        directory: dirname(root),
        hasMissingManifest: archive.entries.has('attachments-missing.txt'),
      },
    }
  } finally {
    await archive.close()
  }
}

async function importArchive(ctx, body) {
  if (typeof body.zipPath !== 'string' || body.zipPath.trim() === '') {
    throw new ApiError('INVALID_PATH', 'zipPath is required')
  }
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
    if (!seen.has(value)) {
      seen.add(value)
      files.push(value)
    }
  }
  const mode = body.mode
  if (mode !== 'existing' && mode !== 'new') throw new ApiError('BAD_REQUEST', "mode must be 'existing' or 'new'")

  const root = resolveUserPath(body.zipPath)
  const archive = await openZipArchive(root)
  try {
    const prepared = []
    const failures = []
    const refs = { images: new Map(), files: new Map() }
    for (const entryName of files) {
      try {
        const classification = classifyLogEntryName(entryName)
        if (!classification) throw new ApiError('NOT_SESSION_LOG', entryName)
        const entry = archive.entries.get(entryName)
        if (!entry) throw new ApiError('SESSION_NOT_FOUND', entryName)
        const bytes = await archive.readEntry(entry, { maxBytes: MAX_FILE_BYTES })
        const log = parseArchiveSessionEntry(entryName, bytes, { sizeBytes: entry.uncompressedSize })
        mergeAttachmentRefs(refs, attachmentRefsForLog(log))
        prepared.push({
          sourcePath: entryName,
          title: log.summary.title,
          summary: log.summary,
        })
      } catch (error) {
        const info = errorInfo(error)
        failures.push({
          path: entryName,
          title: null,
          code: info.code,
          detail: info.detail,
        })
      }
    }
    if (prepared.length === 0) {
      throw new ApiError('IMPORT_FAILED', 'no selected log passed validation', { failures })
    }

    const target = mode === 'existing'
      ? await resolveExistingWorkspace(ctx, body.workspaceId)
      : await resolveNewWorkspace(ctx, body.path, body.title)

    const workspace = target.workspace
    const targetDir = target.directory
    const restored = await restoreArchiveAttachments(ctx, archive, refs)
    const imported = []

    for (const item of prepared) {
      let sourceLog
      let id
      try {
        const entry = archive.entries.get(item.sourcePath)
        if (!entry) throw new ApiError('SESSION_NOT_FOUND', item.sourcePath)
        const bytes = await archive.readEntry(entry, { maxBytes: MAX_FILE_BYTES })
        sourceLog = parseArchiveSessionEntry(item.sourcePath, bytes, { sizeBytes: entry.uncompressedSize })
        const inheritedEventCount = sourceLog.inheritedEventCount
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
      source: {
        kind: 'archive',
        path: root,
      },
      attachments: restored.summary,
      warnings: restored.warnings,
    }
  } finally {
    await archive.close()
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
  const files = []
  for (const entry of entries) {
    const fullPath = join(target, entry.name)
    let isDirectory = entry.isDirectory()
    let isZipFile = /\.zip$/i.test(entry.name) && entry.isFile()
    if (!isDirectory && !isZipFile && entry.isSymbolicLink()) {
      try {
        const entryStat = await stat(fullPath)
        isDirectory = entryStat.isDirectory()
        isZipFile = /\.zip$/i.test(entry.name) && entryStat.isFile()
      } catch {
        isDirectory = false
        isZipFile = false
      }
    }
    if (isDirectory) {
      dirs.push({ name: entry.name, path: fullPath })
    } else if (isZipFile) {
      try {
        const fileStat = await stat(fullPath)
        if (fileStat.isFile()) files.push({ name: entry.name, path: fullPath, sizeBytes: fileStat.size })
      } catch {
        // A file that vanished or cannot be read is omitted from the listing.
      }
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  const dirsTruncated = dirs.length > MAX_BROWSE_DIRS
  const visibleDirs = dirsTruncated ? dirs.slice(0, MAX_BROWSE_DIRS) : dirs
  const filesTruncated = files.length > MAX_BROWSE_FILES
  const visibleFiles = filesTruncated ? files.slice(0, MAX_BROWSE_FILES) : files

  const parentDir = dirname(target)
  const downloadsDir = join(home, 'Downloads')
  const shortcuts = [
    { id: 'home', path: home, exists: await pathIsDirectory(home) },
    { id: 'sessions', path: sessionsDir, exists: await pathIsDirectory(sessionsDir) },
    { id: 'downloads', path: downloadsDir, exists: await pathIsDirectory(downloadsDir) },
  ]

  return {
    path: target,
    parent: parentDir === target ? null : parentDir,
    dirs: visibleDirs,
    dirsTruncated,
    files: visibleFiles,
    filesTruncated,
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
    ['/scan-zip', async (body) => {
      if (typeof body.path !== 'string' || body.path.trim() === '') throw new ApiError('INVALID_PATH', 'path is required')
      return scanArchive(body.path)
    }],
    ['/workspaces', async () => ({ items: listWorkspaces(ctx) })],
    ['/mkdir', async (body) => makeDirectory(body.parent, body.name)],
    ['/import', body => importSessions(ctx, body)],
    ['/import-zip', body => importArchive(ctx, body)],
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
