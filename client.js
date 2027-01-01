/*
 * dsh-session-import — Client half.
 *
 * Registers three slots (settings Data row, sidebar footer action, shell
 * overlay) that share one four-step import dialog:
 *   1. pick a local folder or an exported session-log ZIP
 *   2. choose scanned DSH session logs
 *   3. pick an existing workspace or create a new one
 *   4. review the result (including attachment restore notes for ZIP imports)
 *
 * Only the browser module table's React is required; every visible string is
 * routed through the Client locale service. Styles render as component-local
 * <style> elements so unmounting removes them.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-import',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useRef, useState, useSyncExternalStore } = React;

    const NS = 'dshSessionImport';

    const zh = {
      'settings.title': '导入 DSH 会话',
      'settings.description': '从本地文件夹或 DSH 导出的 Session 日志 ZIP 扫描会话日志，并导入到已有或新建的工作区。',
      'settings.action': '导入',
      'sidebar.label': '导入会话',
      'sidebar.aria': '导入 DSH 会话',
      'dialog.title': '导入 DSH 会话',
      'dialog.close': '关闭',
      'dialog.cancel': '取消',
      'step.folder': '第 1 步，共 4 步：选择文件夹',
      'step.archive': '第 1 步，共 4 步：选择 Session 日志 ZIP',
      'source.label': '导入来源',
      'source.folder': '文件夹扫描',
      'source.archive': 'Session 日志 ZIP',
      'step.sessions': '第 2 步，共 4 步：选择会话',
      'step.workspace': '第 3 步，共 4 步：选择工作区',
      'step.result': '第 4 步，共 4 步：导入结果',
      'common.next': '下一步',
      'common.back': '上一步',
      'common.loading': '正在加载…',
      'common.unknown': '未知',
      'folder.up': '上一级文件夹',
      'folder.pathLabel': '文件夹路径',
      'folder.pathPlaceholder': '输入文件夹路径',
      'folder.archivePathPlaceholder': '输入文件夹或 ZIP 文件路径',
      'folder.go': '前往',
      'folder.shortcuts': '快捷位置',
      'folder.shortcutHome': '主目录',
      'folder.shortcutSessions': 'DSH 会话目录',
      'folder.shortcutDownloads': '下载文件夹',
      'folder.current': '当前文件夹',
      'folder.loading': '正在读取文件夹…',
      'folder.empty': '此文件夹中没有子文件夹，可直接扫描此文件夹。',
      'folder.archiveEmpty': '此文件夹中没有子文件夹或 ZIP 文件。',
      'folder.zipEmpty': '此文件夹中没有 ZIP 文件。',
      'folder.zipFiles': 'ZIP 文件',
      'folder.zipTruncated': 'ZIP 文件过多，仅显示前 500 个；可直接输入 ZIP 路径读取。',
      'folder.readZip': '读取 Session 日志',
      'folder.readingZip': '正在读取 ZIP…',
      'folder.truncated': '子文件夹过多，仅显示前 2000 个；可直接输入路径前往。',
      'folder.scan': '扫描此文件夹',
      'folder.scanning': '正在扫描…',
      'sessions.found': '找到 {count} 个会话',
      'sessions.truncatedBadge': '结果已截断',
      'sessions.selectAll': '全选',
      'sessions.deselectAll': '取消全选',
      'sessions.selectedCount': '已选 {count} / {total}',
      'sessions.empty': '没有找到可导入的 DSH 会话日志。',
      'sessions.issuesTitle': '跳过的文件或提示（{count}）',
      'sessions.truncatedNote': '扫描范围达到上限，结果可能不完整。请缩小文件夹范围或分批导入。',
      'sessions.rescan': '重新扫描',
      'sessions.archiveMeta': 'ZIP 文件：{size}，共 {entries} 个条目',
      'sessions.subagentNote': '子代理日志会作为独立会话导入，不会恢复与原会话的父子关系。',
      'session.untitled': '未命名会话',
      'session.seeded': '含继承前缀',
      'session.subagent': '子代理',
      'session.attachments': '附件：{images} 张图片，{files} 个文件',
      'session.attachmentsMissing': '缺失 {count} 个附件',
      'session.meta': '用户 {user} · 助手 {assistant} · {size}',
      'session.updated': '更新于 {time}',
      'session.created': '创建于 {time}',
      'workspace.targetSummary': '将导入 {count} 个会话，来源：{path}',
      'workspace.existingTitle': '导入到已有工作区',
      'workspace.noWorkspaces': '还没有工作区，请创建一个新工作区。',
      'workspace.untitled': '未命名工作区',
      'workspace.sessionCount': '{count} 个会话',
      'workspace.noDirectory': '（无主目录）',
      'workspace.newTitle': '新建工作区',
      'workspace.newRadio': '新建工作区',
      'workspace.directoryLabel': '工作区目录',
      'workspace.directoryPlaceholder': '输入已存在的文件夹路径，或在下方新建文件夹',
      'workspace.useScanned': '使用当前扫描的文件夹',
      'workspace.nameLabel': '工作区名称（可选）',
      'workspace.namePlaceholder': '留空则使用文件夹名称',
      'workspace.mkdirTitle': '新建文件夹',
      'workspace.mkdirParent': '上级目录',
      'workspace.mkdirName': '文件夹名称',
      'workspace.mkdirNamePlaceholder': '例如 my-project',
      'workspace.mkdirCreate': '创建文件夹',
      'workspace.mkdirCreating': '正在创建…',
      'workspace.mkdirDone': '已创建文件夹：{path}',
      'workspace.mkdirRequired': '请填写上级目录和文件夹名称。',
      'workspace.import': '导入 {count} 个会话',
      'workspace.importing': '正在导入…',
      'workspace.chooseRequired': '请选择一个已有工作区。',
      'workspace.pathRequired': '请填写新工作区的目录路径。',
      'result.success': '导入完成',
      'result.partial': '部分导入完成',
      'result.failed': '导入失败',
      'result.counts': '成功 {imported} 个，失败 {failed} 个',
      'result.workspaceNew': '新建的工作区',
      'result.workspaceExisting': '已有工作区',
      'result.importedTitle': '已导入的会话（{count}）',
      'result.failedTitle': '失败的会话（{count}）',
      'result.refreshNote': '会话列表已刷新，可在对应工作区中打开这些会话。',
      'result.importMore': '继续导入',
      'result.done': '完成',
      'result.attachmentsSummary': '附件：已恢复图片 {images} 个、文件 {files} 个；缺失 {missing} 个，失败 {failed} 个',
      'result.attachmentsUnavailable': '当前环境未提供附件服务，{count} 个附件引用未恢复。',
      'result.warningsTitle': '附件提示（{count}）',
      'result.warningsTruncated': '另有 {count} 条附件提示未显示。',
      'error.fallback': '操作失败',
      'error.INVALID_PATH': '路径无效。',
      'error.NOT_FOUND': '找不到指定的路径。',
      'error.NOT_DIRECTORY': '指定的路径不是文件夹。',
      'error.NOT_FILE': '指定的路径不是文件。',
      'error.READ_FAILED': '读取文件或文件夹失败。',
      'error.INVALID_SESSION_LOG': '会话日志格式无效或已损坏。',
      'error.UNSUPPORTED_VERSION': '不支持的会话日志版本。',
      'error.FILE_TOO_LARGE': '会话日志文件过大。',
      'error.NOT_SESSION_LOG': '所选文件不是 DSH 会话日志。',
      'error.NO_FILES': '没有选择要导入的文件。',
      'error.TOO_MANY_FILES': '一次选择的文件过多（最多 500 个）。',
      'error.BAD_REQUEST': '请求无效。',
      'error.WORKSPACE_NOT_FOUND': '找不到所选工作区。',
      'error.WORKSPACE_DIR_MISSING': '工作区目录不存在或不是文件夹。',
      'error.WORKSPACE_FAILED': '创建工作区失败。',
      'error.IMPORT_FAILED': '写入会话失败。',
      'error.ATTACH_FAILED': '会话已写入，但未能添加到工作区。',
      'error.INTERNAL': '服务器内部错误。',
      'error.SESSION_NOT_FOUND': '找不到会话日志文件。',
      'error.INVALID_NAME': '文件夹名称无效。',
      'error.MKDIR_FAILED': '创建文件夹失败。',
      'error.SEEDED_NO_MARKER': '种子会话缺少继承结束标记。',
      'error.UNSEEDED_HAS_MARKER': '非种子会话包含非法的继承结束标记。',
      'error.SCAN_TRUNCATED': '扫描的文件夹数量达到上限，部分目录未扫描。',
      'error.SCAN_TRUNCATED_SESSIONS': '找到的会话数量达到上限，仅列出前 500 个。',
      'error.NETWORK': '无法连接到 DSH 服务。',
      'error.BAD_RESPONSE': '服务返回了无法解析的响应。',
      'error.INVALID_ARCHIVE': 'ZIP 文件无效或已损坏。',
      'error.UNSUPPORTED_ARCHIVE': '不支持此 ZIP 文件的格式（例如加密或多卷归档）。',
      'error.ARCHIVE_TOO_LARGE': 'ZIP 文件或其中的条目过大。',
      'error.ARCHIVE_TOO_MANY_ENTRIES': 'ZIP 文件包含的条目过多。',
      'error.ARCHIVE_ENTRY_CORRUPT': 'ZIP 条目已损坏或校验失败。',
      'error.ARCHIVE_UNSAFE_ENTRY': '已跳过不安全的 ZIP 条目路径。',
      'error.ATTACHMENTS_UNAVAILABLE': '当前环境未提供附件服务，未恢复附件。',
      'error.ATTACHMENT_MISSING': 'ZIP 中缺少该附件。',
      'error.ATTACHMENT_RESTORE_FAILED': '恢复附件失败。',
      'error.ATTACHMENT_ID_MISMATCH': '附件存储后的标识与日志引用不一致。',
      'error.ATTACHMENT_CORRUPT': '附件引用或数据无效。',
    };

    const en = {
      'settings.title': 'Import sessions',
      'settings.description': 'Scan DSH session logs from a local folder or an exported Session log ZIP and import them into an existing or new workspace.',
      'settings.action': 'Import',
      'sidebar.label': 'Import sessions',
      'sidebar.aria': 'Import DSH sessions',
      'dialog.title': 'Import DSH sessions',
      'dialog.close': 'Close',
      'dialog.cancel': 'Cancel',
      'step.folder': 'Step 1 of 4: Choose a folder',
      'step.archive': 'Step 1 of 4: Choose a session log ZIP',
      'source.label': 'Import source',
      'source.folder': 'Folder scan',
      'source.archive': 'Session log ZIP',
      'step.sessions': 'Step 2 of 4: Choose sessions',
      'step.workspace': 'Step 3 of 4: Choose a workspace',
      'step.result': 'Step 4 of 4: Import result',
      'common.next': 'Next',
      'common.back': 'Back',
      'common.loading': 'Loading…',
      'common.unknown': 'Unknown',
      'folder.up': 'Parent folder',
      'folder.pathLabel': 'Folder path',
      'folder.pathPlaceholder': 'Enter a folder path',
      'folder.archivePathPlaceholder': 'Enter a folder or ZIP file path',
      'folder.go': 'Go',
      'folder.shortcuts': 'Shortcuts',
      'folder.shortcutHome': 'Home',
      'folder.shortcutSessions': 'DSH sessions',
      'folder.shortcutDownloads': 'Downloads',
      'folder.current': 'Current folder',
      'folder.loading': 'Reading folder…',
      'folder.empty': 'This folder has no subfolders. You can scan this folder directly.',
      'folder.archiveEmpty': 'This folder has no subfolders or ZIP files.',
      'folder.zipEmpty': 'This folder has no ZIP files.',
      'folder.zipFiles': 'ZIP files',
      'folder.zipTruncated': 'Too many ZIP files; showing the first 500. Enter a ZIP path directly to open one.',
      'folder.readZip': 'Read session log',
      'folder.readingZip': 'Reading ZIP…',
      'folder.truncated': 'Too many subfolders; showing the first 2000. Type a path to go elsewhere.',
      'folder.scan': 'Scan this folder',
      'folder.scanning': 'Scanning…',
      'sessions.found': 'Found {count} sessions',
      'sessions.truncatedBadge': 'Truncated',
      'sessions.selectAll': 'Select all',
      'sessions.deselectAll': 'Deselect all',
      'sessions.selectedCount': '{count} of {total} selected',
      'sessions.empty': 'No importable DSH session logs were found.',
      'sessions.issuesTitle': 'Skipped files and notes ({count})',
      'sessions.truncatedNote': 'The scan reached its limit and may be incomplete. Narrow the folder or import in batches.',
      'sessions.rescan': 'Rescan',
      'sessions.archiveMeta': 'ZIP file: {size}, {entries} entries',
      'sessions.subagentNote': 'Subagent logs are imported as independent sessions; parent/child links are not restored.',
      'session.untitled': 'Untitled session',
      'session.seeded': 'Inherited prefix',
      'session.subagent': 'Subagent',
      'session.attachments': 'Attachments: {images} images, {files} files',
      'session.attachmentsMissing': '{count} attachments missing',
      'session.meta': '{user} user · {assistant} assistant · {size}',
      'session.updated': 'Updated {time}',
      'session.created': 'Created {time}',
      'workspace.targetSummary': 'Importing {count} sessions from: {path}',
      'workspace.existingTitle': 'Import into an existing workspace',
      'workspace.noWorkspaces': 'There are no workspaces yet. Create a new workspace.',
      'workspace.untitled': 'Untitled workspace',
      'workspace.sessionCount': '{count} sessions',
      'workspace.noDirectory': '(no main directory)',
      'workspace.newTitle': 'New workspace',
      'workspace.newRadio': 'Create a new workspace',
      'workspace.directoryLabel': 'Workspace directory',
      'workspace.directoryPlaceholder': 'Enter an existing folder path, or create a folder below',
      'workspace.useScanned': 'Use scanned folder',
      'workspace.nameLabel': 'Workspace name (optional)',
      'workspace.namePlaceholder': 'Leave empty to use the folder name',
      'workspace.mkdirTitle': 'Create a folder',
      'workspace.mkdirParent': 'Parent directory',
      'workspace.mkdirName': 'Folder name',
      'workspace.mkdirNamePlaceholder': 'e.g. my-project',
      'workspace.mkdirCreate': 'Create folder',
      'workspace.mkdirCreating': 'Creating…',
      'workspace.mkdirDone': 'Created folder: {path}',
      'workspace.mkdirRequired': 'Enter a parent directory and a folder name.',
      'workspace.import': 'Import {count} sessions',
      'workspace.importing': 'Importing…',
      'workspace.chooseRequired': 'Choose an existing workspace.',
      'workspace.pathRequired': 'Enter a directory path for the new workspace.',
      'result.success': 'Import complete',
      'result.partial': 'Import partially complete',
      'result.failed': 'Import failed',
      'result.counts': '{imported} succeeded, {failed} failed',
      'result.workspaceNew': 'New workspace',
      'result.workspaceExisting': 'Existing workspace',
      'result.importedTitle': 'Imported sessions ({count})',
      'result.failedTitle': 'Failed sessions ({count})',
      'result.refreshNote': 'The session list was refreshed; open these sessions from the workspace.',
      'result.importMore': 'Import more',
      'result.done': 'Done',
      'result.attachmentsSummary': 'Attachments: {images} images and {files} files restored; {missing} missing, {failed} failed',
      'result.attachmentsUnavailable': 'The attachment service is unavailable in this environment; {count} attachment references were not restored.',
      'result.warningsTitle': 'Attachment notes ({count})',
      'result.warningsTruncated': '{count} more attachment notes were not shown.',
      'error.fallback': 'Operation failed',
      'error.INVALID_PATH': 'The path is invalid.',
      'error.NOT_FOUND': 'The path was not found.',
      'error.NOT_DIRECTORY': 'The path is not a folder.',
      'error.NOT_FILE': 'The path is not a file.',
      'error.READ_FAILED': 'Reading the file or folder failed.',
      'error.INVALID_SESSION_LOG': 'The session log is malformed or corrupted.',
      'error.UNSUPPORTED_VERSION': 'The session log version is not supported.',
      'error.FILE_TOO_LARGE': 'The session log file is too large.',
      'error.NOT_SESSION_LOG': 'The selected file is not a DSH session log.',
      'error.NO_FILES': 'No files were selected for import.',
      'error.TOO_MANY_FILES': 'Too many files selected at once (limit 500).',
      'error.BAD_REQUEST': 'The request is invalid.',
      'error.WORKSPACE_NOT_FOUND': 'The selected workspace was not found.',
      'error.WORKSPACE_DIR_MISSING': 'The workspace directory is missing or not a folder.',
      'error.WORKSPACE_FAILED': 'Creating the workspace failed.',
      'error.IMPORT_FAILED': 'Writing the session failed.',
      'error.ATTACH_FAILED': 'The session was stored but could not be added to the workspace.',
      'error.INTERNAL': 'Internal server error.',
      'error.SESSION_NOT_FOUND': 'The session log file was not found.',
      'error.INVALID_NAME': 'The folder name is invalid.',
      'error.MKDIR_FAILED': 'Creating the folder failed.',
      'error.SEEDED_NO_MARKER': 'The seeded session lacks its inherited end-seed marker.',
      'error.UNSEEDED_HAS_MARKER': 'The unseeded session contains an invalid inherited end-seed marker.',
      'error.SCAN_TRUNCATED': 'The folder scan limit was reached; some directories were not scanned.',
      'error.SCAN_TRUNCATED_SESSIONS': 'The session limit was reached; only the first 500 are listed.',
      'error.NETWORK': 'Could not reach the DSH service.',
      'error.BAD_RESPONSE': 'The service returned an unreadable response.',
      'error.INVALID_ARCHIVE': 'The ZIP file is invalid or corrupted.',
      'error.UNSUPPORTED_ARCHIVE': 'This ZIP format is not supported (for example encrypted or multi-disk archives).',
      'error.ARCHIVE_TOO_LARGE': 'The ZIP file or one of its entries is too large.',
      'error.ARCHIVE_TOO_MANY_ENTRIES': 'The ZIP file contains too many entries.',
      'error.ARCHIVE_ENTRY_CORRUPT': 'A ZIP entry is corrupted or failed verification.',
      'error.ARCHIVE_UNSAFE_ENTRY': 'Unsafe ZIP entry paths were skipped.',
      'error.ATTACHMENTS_UNAVAILABLE': 'The attachment service is unavailable in this environment; attachments were not restored.',
      'error.ATTACHMENT_MISSING': 'This attachment is missing from the ZIP file.',
      'error.ATTACHMENT_RESTORE_FAILED': 'Restoring the attachment failed.',
      'error.ATTACHMENT_ID_MISMATCH': 'The stored attachment identity does not match the log reference.',
      'error.ATTACHMENT_CORRUPT': 'The attachment reference or data is invalid.',
    };

    const CSS = `
.dsi-row{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:16px 0}
.dsi-row-text{min-width:0}
.dsi-row-title{font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary,#1f2328)}
.dsi-row-description{margin-top:4px;color:var(--dsw-alias-label-secondary,#6b7280);font-size:12px;line-height:18px}
.dsi-row-action{display:inline-flex;align-items:center;justify-content:center;flex:none;height:36px;min-width:58px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-module-platform,#eef0f3);color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:14px;line-height:22px;white-space:nowrap;cursor:pointer}
.dsi-side-root{position:relative;flex:none;display:flex;align-items:center;width:100%;height:42px;margin:8px 0 0}
.dsi-side-button{display:inline-flex;align-items:center;gap:8px;width:100%;height:40px;padding:0 10px;border:none;border-radius:12px;background:transparent;color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:14px;cursor:pointer;overflow:hidden}
.dsi-side-button svg{flex:none}
.dsi-side-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsi-side-root.dsi-side-rail{width:36px;height:36px;margin:0;justify-content:center}
.dsi-side-rail .dsi-side-button{justify-content:center;gap:0;width:36px;height:36px;padding:0;border-radius:50%}
.dsi-root{pointer-events:auto;position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:max(24px,var(--dsh-frame-overlay-top,24px)) 24px;box-sizing:border-box}
.dsi-mask{position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.42));backdrop-filter:var(--dsw-mask-blur,blur(2px));animation:dsi-fade var(--ds-transition-duration,.2s) var(--ds-ease-in-out,cubic-bezier(.4,0,.2,1))}
.dsi-dialog{position:relative;z-index:1;display:flex;flex-direction:column;width:min(760px,100%);max-height:100%;box-sizing:border-box;overflow:hidden;border:0;border-radius:var(--dsw-radius-panel,28px);background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary,#1f2328);box-shadow:var(--dsw-elevation-prominent,0 16px 48px rgba(0,0,0,.22));font-family:inherit;font-size:14px;line-height:20px;animation:dsi-fade var(--ds-transition-duration,.2s) var(--ds-ease-in-out,cubic-bezier(.4,0,.2,1))}
.dsi-dialog *{box-sizing:border-box}
.dsi-dialog:focus{outline:none}
.dsi-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:22px 24px 12px;flex:none}
.dsi-heading{min-width:0}
.dsi-title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary,#1f2328)}
.dsi-subtitle{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#8a919c)}
.dsi-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);cursor:pointer}
.dsi-close:disabled{opacity:.4;cursor:default}
.dsi-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px 24px 16px;display:flex;flex-direction:column}
.dsi-footer{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 24px 20px}
.dsi-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 16px;border:1px solid transparent;border-radius:var(--dsw-radius-md,12px);font:inherit;font-size:14px;line-height:22px;white-space:nowrap;cursor:pointer;flex:none}
.dsi-btn:disabled,.dsi-chip:disabled,.dsi-dir:disabled{opacity:.5;cursor:default}
.dsi-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4d6bfe));color:var(--dsw-alias-label-primary-foreground,#fff)}
.dsi-btn-outline{border-color:var(--dsw-alias-border-l3,rgba(0,0,0,.16));background:transparent;color:var(--dsw-alias-label-primary,#1f2328)}
.dsi-btn-ghost{background:transparent;color:var(--dsw-alias-label-primary,#1f2328)}
.dsi-icon-btn{width:36px;padding:0}
@media (hover:hover){
.dsi-row-action:hover,.dsi-side-button:hover,.dsi-close:hover,.dsi-btn-ghost:hover,.dsi-btn-outline:hover,.dsi-chip:hover,.dsi-dir:hover,.dsi-tab:hover,.dsi-radio:hover,.dsi-mkdir-summary:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06))}
.dsi-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary,#3f58e0))}
.dsi-close:disabled:hover{background:transparent}
}
.dsi-row-action:focus-visible,.dsi-side-button:focus-visible,.dsi-close:focus-visible,.dsi-btn:focus-visible,.dsi-chip:focus-visible,.dsi-dir:focus-visible,.dsi-tab:focus-visible,.dsi-mkdir-summary:focus-visible,.dsi-input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4d6bfe));outline-offset:2px}
.dsi-stack{display:flex;flex-direction:column;gap:12px;min-width:0}
.dsi-tabs{display:inline-flex;align-self:flex-start;gap:2px;padding:2px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-module-platform,#eef0f3)}
.dsi-tab{height:30px;padding:0 12px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);font:inherit;font-size:13px;line-height:18px;white-space:nowrap;cursor:pointer}
.dsi-tab.is-active{background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2328);box-shadow:0 1px 2px rgba(0,0,0,.08)}
.dsi-tab:disabled{opacity:.5;cursor:default}
.dsi-pathbar{display:flex;gap:8px;align-items:center}
.dsi-input{flex:1 1 auto;min-width:0;width:100%;height:36px;padding:0 12px;border:1px solid var(--dsw-alias-border-l3,rgba(0,0,0,.16));border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:14px}
.dsi-input::placeholder{color:var(--dsw-alias-label-tertiary,#8a919c)}
.dsi-input:disabled{opacity:.6}
.dsi-shortcuts{display:flex;gap:8px;flex-wrap:wrap}
.dsi-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.dsi-folder-box{display:flex;flex-direction:column;min-height:0;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-base,#fff);overflow:hidden}
.dsi-folder-current{display:flex;flex-direction:column;gap:2px;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1))}
.dsi-folder-current-label{font-size:12px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8a919c)}
.dsi-folder-path,.dsi-summary-path,.dsi-ws-path,.dsi-session-path,.dsi-issue-path,.dsi-imported-path,.dsi-failure-path{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280);overflow-wrap:anywhere}
.dsi-folder-path{color:var(--dsw-alias-label-primary,#1f2328)}
.dsi-dir-list{list-style:none;margin:0;padding:6px;max-height:240px;overflow:auto;display:flex;flex-direction:column;gap:2px}
.dsi-dir{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:14px;text-align:left;cursor:pointer}
.dsi-dir svg{flex:none;color:var(--dsw-alias-label-tertiary,#8a919c)}
.dsi-dir-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsi-dir-size{margin-left:auto;flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8a919c);font-variant-numeric:tabular-nums}
.dsi-list-label{padding:6px 10px 2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8a919c)}
.dsi-empty{padding:24px 16px;text-align:center;color:var(--dsw-alias-label-tertiary,#8a919c);font-size:13px;line-height:20px}
.dsi-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#8a919c)}
.dsi-scan-summary{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.dsi-summary-title{font-size:14px;line-height:20px;font-weight:500}
.dsi-select-all{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 2px}
.dsi-check{display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;line-height:20px}
.dsi-selected-count{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#8a919c);font-variant-numeric:tabular-nums}
.dsi-session-label input[type=checkbox],.dsi-check input[type=checkbox],.dsi-radio input[type=radio]{flex:none;width:16px;height:16px;margin:2px 0 0;accent-color:var(--dsw-alias-state-business-primary,#4d6bfe);cursor:pointer}
.dsi-session-list{list-style:none;margin:0;padding:0 2px 0 0;display:flex;flex-direction:column;gap:6px;max-height:320px;overflow:auto}
.dsi-session-item{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-base,#fff)}
.dsi-session-item.is-selected{border-color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.dsi-session-label{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;cursor:pointer}
.dsi-session-main{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-width:0}
.dsi-session-title-row{display:flex;align-items:center;gap:8px;min-width:0}
.dsi-session-title{font-size:14px;line-height:20px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dsi-session-meta{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280)}
.dsi-session-path{font-size:11px;line-height:16px}
.dsi-badge{display:inline-flex;align-items:center;flex:none;height:20px;padding:0 8px;border-radius:999px;font-size:11px;line-height:20px;font-weight:500;white-space:nowrap}
.dsi-badge-neutral{background:var(--dsw-alias-bg-module-platform,#eef0f3);color:var(--dsw-alias-label-secondary,#6b7280)}
.dsi-badge-info{background:rgba(77,107,254,.12);color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.dsi-badge-success{background:rgba(21,128,61,.12);color:var(--dsw-alias-state-success-primary,#15803d)}
.dsi-badge-warn{background:rgba(180,83,9,.13);color:var(--dsw-alias-state-warn-primary,#b45309)}
.dsi-badge-error{background:rgba(185,28,28,.12);color:var(--dsw-alias-state-error-primary,#b91c1c)}
.dsi-section-title{font-size:13px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary,#1f2328)}
.dsi-issues,.dsi-result-section{display:flex;flex-direction:column;gap:6px;min-width:0}
.dsi-issue-list,.dsi-imported-list,.dsi-failure-list{list-style:none;margin:0;padding:6px 8px;display:flex;flex-direction:column;gap:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-base,#fff);overflow:auto}
.dsi-issue-list{max-height:120px}
.dsi-imported-list,.dsi-failure-list{max-height:150px}
.dsi-issue,.dsi-imported-item,.dsi-failure-item{display:flex;flex-direction:column;gap:2px;font-size:12px;line-height:18px;min-width:0}
.dsi-issue-head{display:flex;align-items:flex-start;gap:6px;flex-wrap:wrap}
.dsi-issue-detail,.dsi-failure-detail{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280);overflow-wrap:anywhere}
.dsi-alert{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid transparent;border-radius:var(--dsw-radius-sm,8px);font-size:13px;line-height:19px}
.dsi-alert-error{background:rgba(185,28,28,.08);border-color:rgba(185,28,28,.22);color:var(--dsw-alias-state-error-primary,#b91c1c)}
.dsi-alert-text{font-weight:500}
.dsi-alert-detail{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary,#6b7280);overflow-wrap:anywhere}
.dsi-loading{display:flex;align-items:center;justify-content:center;gap:8px;padding:24px;color:var(--dsw-alias-label-secondary,#6b7280);font-size:13px;line-height:20px}
.dsi-spinner{display:inline-block;width:14px;height:14px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:dsi-spin .8s linear infinite;flex:none}
.dsi-target-summary{font-size:13px;line-height:19px;color:var(--dsw-alias-label-secondary,#6b7280);overflow-wrap:anywhere}
.dsi-fieldset{margin:0;padding:10px 12px 12px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-base,#fff);display:flex;flex-direction:column;gap:8px;min-width:0}
.dsi-fieldset:disabled{opacity:.65}
.dsi-legend{padding:0 4px;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280)}
.dsi-ws-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;max-height:170px;overflow:auto}
.dsi-radio{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid transparent;border-radius:var(--dsw-radius-sm,8px);cursor:pointer;font-size:14px;line-height:20px}
.dsi-radio.is-selected{border-color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.dsi-ws-main{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-width:0}
.dsi-ws-title-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.dsi-ws-title{font-size:14px;line-height:20px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dsi-ws-count{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#8a919c);font-variant-numeric:tabular-nums}
.dsi-ws-path{font-size:11px;line-height:16px}
.dsi-new-fields{display:flex;flex-direction:column;gap:10px;padding:4px 4px 0 26px}
.dsi-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.dsi-field-label{font-size:12px;line-height:16px;color:var(--dsw-alias-label-secondary,#6b7280)}
.dsi-inline{display:flex;align-items:flex-end;gap:8px;min-width:0}
.dsi-inline > .dsi-field,.dsi-grow{flex:1 1 auto;min-width:0}
.dsi-mkdir{border-top:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.1));padding-top:8px}
.dsi-mkdir-summary{cursor:pointer;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280);border-radius:var(--dsw-radius-sm,8px);padding:2px 4px;user-select:none}
.dsi-mkdir-body{display:flex;flex-direction:column;gap:8px;padding-top:8px}
.dsi-success-text{color:var(--dsw-alias-state-success-primary,#15803d)}
.dsi-result-hero{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-base,#fff)}
.dsi-result-hero svg{flex:none}
.dsi-tone-success svg{color:var(--dsw-alias-state-success-primary,#15803d)}
.dsi-tone-warn svg{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dsi-tone-error svg{color:var(--dsw-alias-state-error-primary,#b91c1c)}
.dsi-result-hero-text{min-width:0}
.dsi-result-title{font-size:15px;line-height:22px;font-weight:600;overflow-wrap:anywhere}
.dsi-result-summary{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280)}
.dsi-ws-card{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-base,#fff);min-width:0}
.dsi-ws-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.dsi-ws-card-title{font-size:14px;line-height:20px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dsi-imported-title,.dsi-failure-title{font-size:13px;line-height:18px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dsi-failure-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
@keyframes dsi-fade{from{opacity:0}to{opacity:1}}
@keyframes dsi-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){
.dsi-mask,.dsi-dialog,.dsi-spinner{animation:none}
}
`;

    // -----------------------------------------------------------------------
    // Shared modal store and API helpers
    // -----------------------------------------------------------------------

    function createStore(initial) {
      let state = initial;
      const listeners = new Set();
      return {
        get() { return state; },
        set(next) {
          if (Object.is(state, next)) return;
          state = next;
          for (const listener of [...listeners]) listener();
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      };
    }

    const modalState = createStore({ open: false, session: 0 });

    function openModal() {
      const current = modalState.get();
      modalState.set({ open: true, session: current.session + 1 });
    }

    function closeModal() {
      const current = modalState.get();
      if (current.open) modalState.set({ open: false, session: current.session });
    }

    class ApiClientError extends Error {
      constructor(code, detail, failures, status) {
        super(detail || code);
        this.name = 'ApiClientError';
        this.code = code;
        this.detail = detail || '';
        this.failures = failures || null;
        this.status = status || 0;
      }
    }

    async function api(name, body) {
      const transport = globalThis.__DSH_TRANSPORT__;
      const send = transport && typeof transport.fetch === 'function'
        ? transport.fetch
        : (input, init) => globalThis.fetch(input, init);
      const url = new URL(`api/dsh-session-import/${name}`, document.baseURI).href;
      let response;
      try {
        response = await send(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body || {}),
        });
      } catch (error) {
        throw new ApiClientError('NETWORK', error instanceof Error ? error.message : String(error), null, 0);
      }
      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        throw new ApiClientError('BAD_RESPONSE', `HTTP ${response.status}`, null, response.status);
      }
      if (!payload || payload.ok !== true) {
        const info = payload && typeof payload === 'object' && payload.error ? payload.error : {};
        throw new ApiClientError(
          typeof info.code === 'string' && info.code ? info.code : 'INTERNAL',
          typeof info.detail === 'string' ? info.detail : (typeof info.message === 'string' ? info.message : ''),
          Array.isArray(info.failures) ? info.failures : null,
          response.status,
        );
      }
      return payload;
    }

    function lookup(t, key) {
      const value = t(key);
      return value === key ? null : value;
    }

    function errorLabel(t, code) {
      return lookup(t, `error.${code || 'INTERNAL'}`) || lookup(t, 'error.fallback') || code || '';
    }

    function issueLabel(t, code) {
      return lookup(t, `error.${code}`) || code || t('common.unknown');
    }

    const timeFormatters = new Map();

    function formatTime(value, locale) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
      let formatter = timeFormatters.get(locale);
      if (!formatter) {
        try {
          formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
        } catch (error) {
          formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
        }
        timeFormatters.set(locale, formatter);
      }
      try {
        return formatter.format(value);
      } catch (error) {
        return new Date(value).toLocaleString();
      }
    }

    function formatBytes(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
      const units = ['B', 'KB', 'MB', 'GB'];
      let amount = value;
      let unit = 0;
      while (amount >= 1024 && unit < units.length - 1) {
        amount /= 1024;
        unit += 1;
      }
      const rounded = unit === 0 ? String(Math.round(amount)) : (amount >= 10 ? amount.toFixed(0) : amount.toFixed(1));
      return `${rounded} ${units[unit]}`;
    }

    // -----------------------------------------------------------------------
    // Icons
    // -----------------------------------------------------------------------

    function ImportIcon(props) {
      const size = props && props.size ? props.size : 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('path', { d: 'M12 3.5v10' }),
        h('path', { d: 'M8 9.5l4 4 4-4' }),
        h('path', { d: 'M4.5 15.5v2.75A2.25 2.25 0 0 0 6.75 20.5h10.5a2.25 2.25 0 0 0 2.25-2.25V15.5' })
      );
    }

    function FolderIcon(props) {
      const size = props && props.size ? props.size : 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('path', { d: 'M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5z' })
      );
    }

    function ArchiveIcon(props) {
      const size = props && props.size ? props.size : 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('path', { d: 'M6 3.5h8l4 4v13H6z' }),
        h('path', { d: 'M14 3.5v4h4' }),
        h('path', { d: 'M10 9h2M10 12h2M10 15h2' })
      );
    }

    function UpIcon(props) {
      const size = props && props.size ? props.size : 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('path', { d: 'M6 14l6-6 6 6' })
      );
    }

    function CloseIcon(props) {
      const size = props && props.size ? props.size : 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('path', { d: 'M6 6l12 12' }),
        h('path', { d: 'M18 6L6 18' })
      );
    }

    function SuccessIcon(props) {
      const size = props && props.size ? props.size : 28;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('circle', { cx: 12, cy: 12, r: 9 }),
        h('path', { d: 'M8 12.4l2.6 2.6 5.4-5.6' })
      );
    }

    function WarnIcon(props) {
      const size = props && props.size ? props.size : 28;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('path', { d: 'M12 4l9 16H3z' }),
        h('path', { d: 'M12 10v4' }),
        h('path', { d: 'M12 17h.01' })
      );
    }

    function ErrorIcon(props) {
      const size = props && props.size ? props.size : 28;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false,
      },
        h('circle', { cx: 12, cy: 12, r: 9 }),
        h('path', { d: 'M12 8v4.5' }),
        h('path', { d: 'M12 16h.01' })
      );
    }

    // -----------------------------------------------------------------------
    // Small presentational helpers
    // -----------------------------------------------------------------------

    function Spinner() {
      return h('span', { className: 'dsi-spinner', 'aria-hidden': true });
    }

    function LoadingRow(props) {
      return h('div', { className: 'dsi-loading', role: 'status' },
        h(Spinner, null),
        h('span', null, props.t('common.loading'))
      );
    }

    function ErrorAlert(props) {
      const { t, error } = props;
      if (!error) return null;
      const code = error && typeof error === 'object' && error.code ? error.code : 'INTERNAL';
      const detail = error && typeof error === 'object' && error.detail ? error.detail : '';
      return h('div', { className: 'dsi-alert dsi-alert-error', role: 'alert' },
        h('div', { className: 'dsi-alert-text' }, errorLabel(t, code)),
        detail ? h('code', { className: 'dsi-alert-detail' }, detail) : null
      );
    }

    function Notice(props) {
      const { t, value } = props;
      if (!value) return null;
      if (value.error) return h(ErrorAlert, { t, error: value.error });
      return h('div', { className: 'dsi-alert dsi-alert-error', role: 'alert' },
        h('div', { className: 'dsi-alert-text' }, value.text || t('error.fallback'))
      );
    }

    // -----------------------------------------------------------------------
    // Entry points: General settings row and sidebar footer action
    // -----------------------------------------------------------------------

    function SettingsRow(props) {
      const t = props.t;
      return h('div', { className: 'dsi-row' },
        h('style', null, CSS),
        h('div', { className: 'dsi-row-text' },
          h('div', { className: 'dsi-row-title' }, t('settings.title')),
          h('div', { className: 'dsi-row-description' }, t('settings.description'))
        ),
        h('button', { type: 'button', className: 'dsi-row-action', onClick: props.openModal }, t('settings.action'))
      );
    }

    function SidebarAction(props) {
      const t = props.t;
      const wide = Boolean(props.wide);
      return h('div', { className: wide ? 'dsi-side-root' : 'dsi-side-root dsi-side-rail' },
        h('style', null, CSS),
        h('button', {
          type: 'button',
          className: 'dsi-side-button',
          onClick: props.openModal,
          'aria-label': t('sidebar.aria'),
          title: wide ? undefined : t('sidebar.aria'),
        },
          h(ImportIcon, { size: wide ? 16 : 18 }),
          wide ? h('span', { className: 'dsi-side-label' }, t('sidebar.label')) : null
        )
      );
    }

    // -----------------------------------------------------------------------
    // Overlay host and the four-step import dialog
    // -----------------------------------------------------------------------

    function Overlay(props) {
      const state = useSyncExternalStore(modalState.subscribe, modalState.get);
      if (!state.open) return null;
      return h(ImportDialog, {
        key: `import-${state.session}`,
        t: props.t,
        getLocale: props.getLocale,
        useDocumentPortal: props.useDocumentPortal,
        onClose: props.closeModal,
        refreshSessions: props.refreshSessions,
      });
    }

    function ImportDialog(props) {
      const t = props.t;
      const getLocale = props.getLocale;
      const locale = typeof getLocale === 'function' ? getLocale() : 'en';
      const onClose = props.onClose;
      const titleId = React.useId();
      const dialogRef = useRef(null);
      const busyRef = useRef(false);

      const [step, setStep] = useState('folder');
      const [sourceMode, setSourceMode] = useState('folder');
      const [busy, setBusy] = useState(false);
      busyRef.current = busy;

      // Folder step
      const [browse, setBrowse] = useState(null);
      const [pathInput, setPathInput] = useState('');
      const [browseLoading, setBrowseLoading] = useState(false);
      const [browseError, setBrowseError] = useState(null);

      // Session step
      const [scan, setScan] = useState(null);
      const [selected, setSelected] = useState(() => new Set());
      const [scanning, setScanning] = useState(false);
      const [scanError, setScanError] = useState(null);

      // Workspace step
      const [workspaces, setWorkspaces] = useState([]);
      const [wsLoading, setWsLoading] = useState(false);
      const [wsError, setWsError] = useState(null);
      const [wsMode, setWsMode] = useState('new');
      const [workspaceId, setWorkspaceId] = useState('');
      const [newPath, setNewPath] = useState('');
      const [newTitle, setNewTitle] = useState('');
      const [mkdirParent, setMkdirParent] = useState('');
      const [mkdirName, setMkdirName] = useState('');
      const [mkdirLoading, setMkdirLoading] = useState(false);
      const [mkdirMessage, setMkdirMessage] = useState(null);
      const [formError, setFormError] = useState(null);
      const modeTouchedRef = useRef(false);

      // Result step
      const [result, setResult] = useState(null);

      const requestClose = () => {
        if (!busyRef.current) onClose();
      };
      const requestCloseRef = useRef(requestClose);
      requestCloseRef.current = requestClose;

      // Initial folder load.
      useEffect(() => {
        let cancelled = false;
        setBrowseLoading(true);
        setBrowseError(null);
        api('browse', {}).then((data) => {
          if (cancelled) return;
          setBrowse(data);
          setPathInput(data.path);
        }).catch((error) => {
          if (!cancelled) setBrowseError(error);
        }).finally(() => {
          if (!cancelled) setBrowseLoading(false);
        });
        return () => { cancelled = true; };
      }, []);

      // Focus the dialog on open and on every step change; restore focus on close.
      useEffect(() => {
        const previous = document.activeElement;
        const dialog = dialogRef.current;
        if (dialog) dialog.focus({ preventScroll: true });
        return () => {
          if (previous && typeof previous.focus === 'function' && previous.isConnected) {
            previous.focus({ preventScroll: true });
          }
        };
      }, []);

      useEffect(() => {
        const dialog = dialogRef.current;
        if (dialog) dialog.focus({ preventScroll: true });
      }, [step]);

      // Escape to close (unless importing) and a Tab focus trap inside the dialog.
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.isComposing) return;
          if (event.key === 'Escape') {
            if (busyRef.current) return;
            event.preventDefault();
            event.stopPropagation();
            requestCloseRef.current();
            return;
          }
          if (event.key !== 'Tab') return;
          const dialog = dialogRef.current;
          if (!dialog) return;
          const focusables = Array.from(dialog.querySelectorAll(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          )).filter((element) => element.getClientRects().length > 0);
          if (focusables.length === 0) {
            event.preventDefault();
            dialog.focus({ preventScroll: true });
            return;
          }
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement;
          const outside = !dialog.contains(active);
          if (event.shiftKey) {
            if (outside || active === first || active === dialog) {
              event.preventDefault();
              last.focus();
            }
          } else if (outside || active === last) {
            event.preventDefault();
            first.focus();
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => { document.removeEventListener('keydown', onKeyDown, true); };
      }, []);

      const loadBrowse = async (target) => {
        setBrowseLoading(true);
        setBrowseError(null);
        try {
          const data = await api('browse', target ? { path: target } : {});
          setBrowse(data);
          setPathInput(data.path);
          return data;
        } catch (error) {
          setBrowseError(error);
          return null;
        } finally {
          setBrowseLoading(false);
        }
      };

      const runZipScan = async (zipPath) => {
        const target = typeof zipPath === 'string' ? zipPath.trim() : '';
        if (!target) return;
        setScanning(true);
        setScanError(null);
        setPathInput(target);
        try {
          const data = await api('scan-zip', { path: target });
          setScan(data);
          setSelected(new Set(data.sessions.map((session) => session.filePath)));
          setStep('sessions');
        } catch (error) {
          setScanError(error);
        } finally {
          setScanning(false);
        }
      };

      const goToTyped = () => {
        const value = pathInput.trim();
        if (!value) {
          setPathInput(browse ? browse.path : '');
          return;
        }
        if (sourceMode === 'archive' && /\.zip$/i.test(value)) {
          void runZipScan(value);
          return;
        }
        void loadBrowse(value);
      };

      const switchSource = (mode) => {
        if (mode === sourceMode) return;
        setSourceMode(mode);
        setScanError(null);
        setBrowseError(null);
        if (browse) setPathInput(browse.path);
      };

      const defaultWorkspaceDirectory = () => {
        if (scan && scan.kind === 'archive') {
          return (scan.archive && scan.archive.directory) || (browse ? browse.path : '');
        }
        if (scan && scan.path) return scan.path;
        return browse ? browse.path : '';
      };

      const runScan = async () => {
        const target = browse ? browse.path : '';
        if (!target) return;
        setScanning(true);
        setScanError(null);
        try {
          const data = await api('scan', { path: target });
          setScan(data);
          setSelected(new Set(data.sessions.map((session) => session.filePath)));
          setStep('sessions');
        } catch (error) {
          setScanError(error);
        } finally {
          setScanning(false);
        }
      };

      const enterWorkspaceStep = async () => {
        setFormError(null);
        setWsError(null);
        setMkdirMessage(null);
        const scannedPath = defaultWorkspaceDirectory();
        setNewPath((previous) => (previous.trim() ? previous : scannedPath));
        setMkdirParent((previous) => (previous.trim() ? previous : scannedPath));
        setStep('workspace');
        setWsLoading(true);
        try {
          const data = await api('workspaces', {});
          const items = Array.isArray(data.items) ? data.items : [];
          setWorkspaces(items);
          if (!modeTouchedRef.current) {
            setWsMode(items.length > 0 ? 'existing' : 'new');
          }
          if (items.length > 0) {
            setWorkspaceId((previous) => (
              items.some((item) => item.workspaceId === previous) ? previous : items[0].workspaceId
            ));
          } else {
            setWorkspaceId('');
          }
        } catch (error) {
          setWorkspaces([]);
          setWsError(error);
          setWsMode('new');
        } finally {
          setWsLoading(false);
        }
      };

      const createFolder = async () => {
        setMkdirMessage(null);
        const parent = mkdirParent.trim();
        const name = mkdirName.trim();
        if (!parent || !name) {
          setMkdirMessage({ error: null, text: t('workspace.mkdirRequired') });
          return;
        }
        setMkdirLoading(true);
        try {
          const data = await api('mkdir', { parent, name });
          setNewPath(data.path);
          setMkdirParent(data.path);
          setMkdirName('');
          setMkdirMessage({ text: t('workspace.mkdirDone', { path: data.path }) });
        } catch (error) {
          setMkdirMessage({ error });
        } finally {
          setMkdirLoading(false);
        }
      };

      const refreshSessions = () => {
        if (typeof props.refreshSessions === 'function') props.refreshSessions();
      };

      const runImport = async () => {
        const files = Array.from(selected);
        if (files.length === 0) return;
        if (wsMode === 'existing' && !workspaceId) {
          setFormError({ text: t('workspace.chooseRequired') });
          return;
        }
        if (wsMode === 'new' && !newPath.trim()) {
          setFormError({ text: t('workspace.pathRequired') });
          return;
        }
        setFormError(null);
        setBusy(true);
        busyRef.current = true;
        try {
          const body = { mode: wsMode, files };
          if (wsMode === 'existing') body.workspaceId = workspaceId;
          else {
            body.path = newPath.trim();
            if (newTitle.trim()) body.title = newTitle.trim();
          }
          const isArchive = Boolean(scan && scan.kind === 'archive');
          if (isArchive) body.zipPath = scan.path;
          let data;
          try {
            data = await api(isArchive ? 'import-zip' : 'import', body);
          } catch (error) {
            if (error && Array.isArray(error.failures) && error.failures.length > 0) {
              setResult({
                ok: false,
                error: { code: error.code, detail: error.detail },
                workspace: null,
                sessions: [],
                failures: error.failures,
                importedCount: 0,
                failedCount: error.failures.length,
                attachments: null,
                warnings: [],
              });
              setStep('result');
              refreshSessions();
              return;
            }
            setFormError({ error });
            return;
          }
          setResult({
            ok: true,
            workspace: data.workspace,
            sessions: Array.isArray(data.sessions) ? data.sessions : [],
            failures: Array.isArray(data.failures) ? data.failures : [],
            importedCount: data.importedCount || 0,
            failedCount: data.failedCount || 0,
            attachments: data.attachments || null,
            warnings: Array.isArray(data.warnings) ? data.warnings : [],
          });
          setStep('result');
          refreshSessions();
        } finally {
          setBusy(false);
          busyRef.current = false;
        }
      };

      const importMore = () => {
        setResult(null);
        setFormError(null);
        setScanError(null);
        setBrowseError(null);
        setScan(null);
        setSelected(new Set());
        setWorkspaces([]);
        setWorkspaceId('');
        setNewPath('');
        setNewTitle('');
        setMkdirParent('');
        setMkdirName('');
        setMkdirMessage(null);
        setWsError(null);
        setWsMode('new');
        modeTouchedRef.current = false;
        setStep('folder');
        const target = browse ? browse.path : '';
        if (target) void loadBrowse(target);
      };

      const stepSubtitle = step === 'folder'
        ? (sourceMode === 'archive' ? t('step.archive') : t('step.folder'))
        : step === 'sessions' ? t('step.sessions')
          : step === 'workspace' ? t('step.workspace')
            : t('step.result');

      const handleMask = (event) => {
        if (event.target === event.currentTarget) requestClose();
      };

      // ---- Step 1: folder or session-log ZIP ----
      const archiveMode = sourceMode === 'archive';
      const browsedDirs = browse && Array.isArray(browse.dirs) ? browse.dirs : [];
      const browseFiles = browse && Array.isArray(browse.files) ? browse.files : [];
      const zipPathTyped = /\.zip$/i.test(pathInput.trim());

      const renderDirList = (dirs) => h('ul', { className: 'dsi-dir-list' },
        dirs.map((dir) => h('li', { key: dir.path },
          h('button', {
            type: 'button',
            className: 'dsi-dir',
            onClick: () => { void loadBrowse(dir.path); },
            disabled: scanning,
          },
            h(FolderIcon, { size: 16 }),
            h('span', { className: 'dsi-dir-name' }, dir.name)
          )
        ))
      );

      const renderZipList = (files) => h('ul', { className: 'dsi-dir-list' },
        files.map((file) => h('li', { key: file.path },
          h('button', {
            type: 'button',
            className: 'dsi-dir',
            onClick: () => { void runZipScan(file.path); },
            disabled: scanning,
          },
            h(ArchiveIcon, { size: 16 }),
            h('span', { className: 'dsi-dir-name' }, file.name),
            h('span', { className: 'dsi-dir-size' }, formatBytes(file.sizeBytes))
          )
        ))
      );

      const folderListing = browseLoading
        ? h(LoadingRow, { t })
        : browse
          ? (archiveMode
            ? (browsedDirs.length === 0 && browseFiles.length === 0
              ? h('div', { className: 'dsi-empty' }, t('folder.archiveEmpty'))
              : h(React.Fragment, null,
                browsedDirs.length > 0 ? renderDirList(browsedDirs) : null,
                browseFiles.length > 0
                  ? h(React.Fragment, null,
                    h('div', { className: 'dsi-list-label' }, t('folder.zipFiles')),
                    renderZipList(browseFiles)
                  )
                  : h('p', { className: 'dsi-note' }, t('folder.zipEmpty'))
              ))
            : (browsedDirs.length === 0
              ? h('div', { className: 'dsi-empty' }, t('folder.empty'))
              : renderDirList(browsedDirs)))
          : null;

      const folderBody = h('div', { className: 'dsi-stack' },
        h('div', { className: 'dsi-tabs', role: 'tablist', 'aria-label': t('source.label') },
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': sourceMode === 'folder' ? 'true' : 'false',
            className: sourceMode === 'folder' ? 'dsi-tab is-active' : 'dsi-tab',
            onClick: () => { switchSource('folder'); },
            disabled: browseLoading || scanning,
          }, t('source.folder')),
          h('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': sourceMode === 'archive' ? 'true' : 'false',
            className: sourceMode === 'archive' ? 'dsi-tab is-active' : 'dsi-tab',
            onClick: () => { switchSource('archive'); },
            disabled: browseLoading || scanning,
          }, t('source.archive'))
        ),
        h(ErrorAlert, { t, error: browseError }),
        h(ErrorAlert, { t, error: scanError }),
        h('div', { className: 'dsi-pathbar' },
          h('button', {
            type: 'button',
            className: 'dsi-btn dsi-btn-outline dsi-icon-btn',
            onClick: () => { if (browse && browse.parent) void loadBrowse(browse.parent); },
            disabled: browseLoading || scanning || !browse || !browse.parent,
            title: t('folder.up'),
            'aria-label': t('folder.up'),
          }, h(UpIcon, { size: 16 })),
          h('input', {
            type: 'text',
            className: 'dsi-input',
            value: pathInput,
            onChange: (event) => { setPathInput(event.target.value); },
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                goToTyped();
              }
            },
            placeholder: archiveMode ? t('folder.archivePathPlaceholder') : t('folder.pathPlaceholder'),
            'aria-label': t('folder.pathLabel'),
            spellCheck: false,
            autoComplete: 'off',
            disabled: scanning,
          }),
          h('button', {
            type: 'button',
            className: 'dsi-btn dsi-btn-outline',
            onClick: goToTyped,
            disabled: browseLoading || scanning,
          }, archiveMode && zipPathTyped ? t('folder.readZip') : t('folder.go'))
        ),
        browse && browse.shortcuts && browse.shortcuts.some((shortcut) => shortcut.exists)
          ? h('div', { className: 'dsi-shortcuts', role: 'group', 'aria-label': t('folder.shortcuts') },
            browse.shortcuts.filter((shortcut) => shortcut.exists).map((shortcut) => h('button', {
              key: shortcut.id,
              type: 'button',
              className: 'dsi-chip',
              onClick: () => { void loadBrowse(shortcut.path); },
              disabled: browseLoading || scanning,
            },
              h(FolderIcon, { size: 14 }),
              h('span', null, shortcut.id === 'home' ? t('folder.shortcutHome')
                : shortcut.id === 'sessions' ? t('folder.shortcutSessions')
                  : shortcut.id === 'downloads' ? t('folder.shortcutDownloads')
                    : shortcut.id)
            ))
          )
          : null,
        h('div', { className: 'dsi-folder-box' },
          h('div', { className: 'dsi-folder-current' },
            h('span', { className: 'dsi-folder-current-label' }, t('folder.current')),
            h('code', { className: 'dsi-folder-path' }, browse ? browse.path : t('folder.loading'))
          ),
          folderListing
        ),
        browse && browse.dirsTruncated ? h('p', { className: 'dsi-note' }, t('folder.truncated')) : null,
        archiveMode && browse && browse.filesTruncated ? h('p', { className: 'dsi-note' }, t('folder.zipTruncated')) : null
      );

      const folderFooter = archiveMode
        ? h(React.Fragment, null,
          h('button', {
            type: 'button',
            className: 'dsi-btn dsi-btn-ghost',
            onClick: requestClose,
            disabled: scanning,
          }, t('dialog.cancel')),
          h('button', {
            type: 'button',
            className: 'dsi-btn dsi-btn-primary',
            onClick: () => { void runZipScan(pathInput.trim()); },
            disabled: browseLoading || scanning || !zipPathTyped,
          }, scanning
            ? h(React.Fragment, null, h(Spinner, null), t('folder.readingZip'))
            : t('folder.readZip'))
        )
        : h(React.Fragment, null,
          h('button', {
            type: 'button',
            className: 'dsi-btn dsi-btn-ghost',
            onClick: requestClose,
            disabled: scanning,
          }, t('dialog.cancel')),
          h('button', {
            type: 'button',
            className: 'dsi-btn dsi-btn-primary',
            onClick: () => { void runScan(); },
            disabled: browseLoading || scanning || !browse,
          }, scanning ? h(React.Fragment, null, h(Spinner, null), t('folder.scanning')) : t('folder.scan'))
        );

      // ---- Step 2: sessions ----
      const sessions = scan && Array.isArray(scan.sessions) ? scan.sessions : [];
      const hasSubagents = sessions.some((session) => session.isSubagent);
      const allSelected = sessions.length > 0 && selected.size === sessions.length;
      const someSelected = selected.size > 0 && !allSelected;

      const toggleAll = () => {
        if (allSelected) setSelected(new Set());
        else setSelected(new Set(sessions.map((session) => session.filePath)));
      };
      const toggleOne = (filePath) => {
        setSelected((previous) => {
          const next = new Set(previous);
          if (next.has(filePath)) next.delete(filePath);
          else next.add(filePath);
          return next;
        });
      };

      const renderSessionItem = (session) => {
        const checked = selected.has(session.filePath);
        const title = session.title || t('session.untitled');
        return h('li', { key: session.filePath, className: checked ? 'dsi-session-item is-selected' : 'dsi-session-item' },
          h('label', { className: 'dsi-session-label' },
            h('input', {
              type: 'checkbox',
              checked,
              onChange: () => { toggleOne(session.filePath); },
              'aria-label': title,
            }),
            h('div', { className: 'dsi-session-main' },
              h('div', { className: 'dsi-session-title-row' },
                h('span', { className: 'dsi-session-title', title }, title),
                session.isSubagent ? h('span', { className: 'dsi-badge dsi-badge-neutral' }, t('session.subagent')) : null,
                session.isSeeded ? h('span', { className: 'dsi-badge dsi-badge-info' }, t('session.seeded')) : null
              ),
              h('div', { className: 'dsi-session-meta' },
                h('span', null, t('session.meta', {
                  user: session.userMessages,
                  assistant: session.assistantMessages,
                  size: formatBytes(session.sizeBytes),
                })),
                session.attachments && (session.attachments.images > 0 || session.attachments.files > 0)
                  ? h('span', null, t('session.attachments', {
                    images: session.attachments.images,
                    files: session.attachments.files,
                  }))
                  : null,
                session.attachments && session.attachments.missing > 0
                  ? h('span', { className: 'dsi-badge dsi-badge-warn' }, t('session.attachmentsMissing', { count: session.attachments.missing }))
                  : null,
                h('span', null, t('session.created', { time: formatTime(session.createdAt, locale) })),
                h('span', null, t('session.updated', { time: formatTime(session.updatedAt, locale) }))
              ),
              h('code', { className: 'dsi-session-path' }, session.filePath)
            )
          )
        );
      };

      const sessionsBody = h('div', { className: 'dsi-stack' },
        h(ErrorAlert, { t, error: scanError }),
        scan ? h(React.Fragment, null,
          h('div', { className: 'dsi-scan-summary' },
            h('div', { style: { minWidth: 0 } },
              h('div', { className: 'dsi-summary-title' }, t('sessions.found', { count: sessions.length })),
              h('code', { className: 'dsi-summary-path' }, scan.path),
              scan.kind === 'archive' && scan.archive
                ? h('div', { className: 'dsi-note' }, t('sessions.archiveMeta', {
                  size: formatBytes(scan.archive.sizeBytes),
                  entries: scan.archive.entryCount,
                }))
                : null
            ),
            scan.truncated ? h('span', { className: 'dsi-badge dsi-badge-warn' }, t('sessions.truncatedBadge')) : null
          ),
          hasSubagents ? h('p', { className: 'dsi-note' }, t('sessions.subagentNote')) : null,
          sessions.length > 0 ? h('div', { className: 'dsi-select-all' },
            h('label', { className: 'dsi-check' },
              h('input', {
                type: 'checkbox',
                checked: allSelected,
                ref: (element) => {
                  if (element) element.indeterminate = someSelected;
                },
                onChange: toggleAll,
              }),
              h('span', null, allSelected ? t('sessions.deselectAll') : t('sessions.selectAll'))
            ),
            h('span', { className: 'dsi-selected-count' }, t('sessions.selectedCount', { count: selected.size, total: sessions.length }))
          ) : null,
          sessions.length === 0
            ? h('div', { className: 'dsi-empty' }, t('sessions.empty'))
            : h('ul', { className: 'dsi-session-list' }, sessions.map(renderSessionItem)),
          Array.isArray(scan.issues) && scan.issues.length > 0
            ? h('div', { className: 'dsi-issues' },
              h('div', { className: 'dsi-section-title' }, t('sessions.issuesTitle', { count: scan.issues.length })),
              h('ul', { className: 'dsi-issue-list' },
                scan.issues.map((issue, index) => h('li', { key: `${issue.path}:${index}`, className: 'dsi-issue' },
                  h('div', { className: 'dsi-issue-head' },
                    h('span', { className: 'dsi-badge dsi-badge-warn' }, issueLabel(t, issue.code)),
                    h('code', { className: 'dsi-issue-path' }, issue.path)
                  ),
                  issue.detail ? h('div', { className: 'dsi-issue-detail' }, issue.detail) : null
                ))
              )
            )
            : null,
          scan.truncated ? h('p', { className: 'dsi-note' }, t('sessions.truncatedNote')) : null
        ) : h('div', { className: 'dsi-empty' }, t('sessions.empty'))
      );

      const sessionsFooter = h(React.Fragment, null,
        h('button', {
          type: 'button',
          className: 'dsi-btn dsi-btn-ghost',
          onClick: () => { setScanError(null); setStep('folder'); },
          disabled: scanning,
        }, t('common.back')),
        h('button', {
          type: 'button',
          className: 'dsi-btn dsi-btn-outline',
          onClick: () => {
            if (scan && scan.kind === 'archive') void runZipScan(scan.path);
            else void runScan();
          },
          disabled: scanning,
        }, scanning
          ? h(React.Fragment, null, h(Spinner, null), scan && scan.kind === 'archive' ? t('folder.readingZip') : t('folder.scanning'))
          : t('sessions.rescan')),
        h('button', {
          type: 'button',
          className: 'dsi-btn dsi-btn-primary',
          onClick: () => { void enterWorkspaceStep(); },
          disabled: scanning || selected.size === 0,
        }, t('common.next'))
      );

      // ---- Step 3: workspace ----
      const canImport = !busy && !wsLoading && selected.size > 0 && (
        wsMode === 'existing' ? Boolean(workspaceId) : Boolean(newPath.trim())
      );

      const workspaceBody = h('div', { className: 'dsi-stack' },
        h(ErrorAlert, { t, error: wsError }),
        h(Notice, { t, value: formError }),
        h('div', { className: 'dsi-target-summary' },
          t('workspace.targetSummary', { count: selected.size, path: scan ? scan.path : '' })
        ),
        wsLoading
          ? h(LoadingRow, { t })
          : h(React.Fragment, null,
            h('fieldset', { className: 'dsi-fieldset', disabled: busy },
              h('legend', { className: 'dsi-legend' }, t('workspace.existingTitle')),
              workspaces.length === 0
                ? h('p', { className: 'dsi-note' }, t('workspace.noWorkspaces'))
                : h('ul', { className: 'dsi-ws-list' },
                  workspaces.map((workspace) => {
                    const active = wsMode === 'existing' && workspaceId === workspace.workspaceId;
                    return h('li', { key: workspace.workspaceId },
                      h('label', { className: active ? 'dsi-radio is-selected' : 'dsi-radio' },
                        h('input', {
                          type: 'radio',
                          name: 'dsi-workspace-mode',
                          checked: active,
                          onChange: () => {
                            modeTouchedRef.current = true;
                            setWsMode('existing');
                            setWorkspaceId(workspace.workspaceId);
                            setFormError(null);
                          },
                        }),
                        h('div', { className: 'dsi-ws-main' },
                          h('div', { className: 'dsi-ws-title-row' },
                            h('span', { className: 'dsi-ws-title' }, workspace.title || t('workspace.untitled')),
                            h('span', { className: 'dsi-ws-count' }, t('workspace.sessionCount', { count: workspace.sessionCount }))
                          ),
                          h('code', { className: 'dsi-ws-path' }, workspace.mainDirectory || t('workspace.noDirectory'))
                        )
                      )
                    );
                  })
                )
            ),
            h('fieldset', { className: 'dsi-fieldset', disabled: busy },
              h('legend', { className: 'dsi-legend' }, t('workspace.newTitle')),
              h('label', { className: 'dsi-radio' },
                h('input', {
                  type: 'radio',
                  name: 'dsi-workspace-mode',
                  checked: wsMode === 'new',
                  onChange: () => {
                    modeTouchedRef.current = true;
                    setWsMode('new');
                    setFormError(null);
                  },
                }),
                h('span', null, t('workspace.newRadio'))
              ),
              wsMode === 'new' ? h('div', { className: 'dsi-new-fields' },
                h('label', { className: 'dsi-field' },
                  h('span', { className: 'dsi-field-label' }, t('workspace.directoryLabel')),
                  h('div', { className: 'dsi-inline' },
                    h('input', {
                      type: 'text',
                      className: 'dsi-input',
                      value: newPath,
                      onChange: (event) => { setNewPath(event.target.value); },
                      placeholder: t('workspace.directoryPlaceholder'),
                      spellCheck: false,
                      autoComplete: 'off',
                      disabled: busy,
                    }),
                    h('button', {
                      type: 'button',
                      className: 'dsi-btn dsi-btn-outline',
                      onClick: () => { setNewPath(defaultWorkspaceDirectory()); },
                      disabled: busy || !defaultWorkspaceDirectory(),
                    }, t('workspace.useScanned'))
                  )
                ),
                h('label', { className: 'dsi-field' },
                  h('span', { className: 'dsi-field-label' }, t('workspace.nameLabel')),
                  h('input', {
                    type: 'text',
                    className: 'dsi-input',
                    value: newTitle,
                    onChange: (event) => { setNewTitle(event.target.value); },
                    placeholder: t('workspace.namePlaceholder'),
                    maxLength: 120,
                    disabled: busy,
                  })
                ),
                h('details', { className: 'dsi-mkdir' },
                  h('summary', { className: 'dsi-mkdir-summary' }, t('workspace.mkdirTitle')),
                  h('div', { className: 'dsi-mkdir-body' },
                    h('label', { className: 'dsi-field' },
                      h('span', { className: 'dsi-field-label' }, t('workspace.mkdirParent')),
                      h('input', {
                        type: 'text',
                        className: 'dsi-input',
                        value: mkdirParent,
                        onChange: (event) => { setMkdirParent(event.target.value); },
                        spellCheck: false,
                        autoComplete: 'off',
                        disabled: busy || mkdirLoading,
                      })
                    ),
                    h('div', { className: 'dsi-inline' },
                      h('label', { className: 'dsi-field dsi-grow' },
                        h('span', { className: 'dsi-field-label' }, t('workspace.mkdirName')),
                        h('input', {
                          type: 'text',
                          className: 'dsi-input',
                          value: mkdirName,
                          onChange: (event) => { setMkdirName(event.target.value); },
                          onKeyDown: (event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              void createFolder();
                            }
                          },
                          placeholder: t('workspace.mkdirNamePlaceholder'),
                          spellCheck: false,
                          autoComplete: 'off',
                          disabled: busy || mkdirLoading,
                        })
                      ),
                      h('button', {
                        type: 'button',
                        className: 'dsi-btn dsi-btn-outline',
                        onClick: () => { void createFolder(); },
                        disabled: busy || mkdirLoading,
                      }, mkdirLoading ? h(React.Fragment, null, h(Spinner, null), t('workspace.mkdirCreating')) : t('workspace.mkdirCreate'))
                    ),
                    mkdirMessage
                      ? (mkdirMessage.error
                        ? h(ErrorAlert, { t, error: mkdirMessage.error })
                        : h('p', { className: 'dsi-note dsi-success-text', role: 'status' }, mkdirMessage.text))
                      : null
                  )
                )
              ) : null
            )
          )
      );

      const workspaceFooter = h(React.Fragment, null,
        h('button', {
          type: 'button',
          className: 'dsi-btn dsi-btn-ghost',
          onClick: () => { if (!busy) { setFormError(null); setStep('sessions'); } },
          disabled: busy,
        }, t('common.back')),
        h('button', {
          type: 'button',
          className: 'dsi-btn dsi-btn-primary',
          onClick: () => { void runImport(); },
          disabled: !canImport,
        }, busy ? h(React.Fragment, null, h(Spinner, null), t('workspace.importing')) : t('workspace.import', { count: selected.size }))
      );

      // ---- Step 4: result ----
      const renderResult = () => {
        const r = result;
        if (!r) return null;
        const failures = Array.isArray(r.failures) ? r.failures : [];
        const imported = Array.isArray(r.sessions) ? r.sessions : [];
        const warnings = Array.isArray(r.warnings) ? r.warnings : [];
        const att = r.attachments && typeof r.attachments === 'object' ? r.attachments : null;
        const importedCount = r.importedCount || 0;
        const failedCount = r.failedCount || failures.length;
        const attachmentIssue = Boolean(att && (att.missing > 0 || att.failed > 0 || att.unavailable));
        const hasAttachmentWarnings = attachmentIssue || failures.length > 0;
        const tone = r.ok
          ? (failedCount === 0 && !hasAttachmentWarnings ? 'success' : (importedCount > 0 ? 'warn' : 'error'))
          : 'error';
        const heading = r.ok
          ? (failedCount === 0 && !hasAttachmentWarnings ? t('result.success') : (importedCount > 0 ? t('result.partial') : t('result.failed')))
          : t('result.failed');
        const visibleWarnings = att && att.unavailable
          ? warnings.filter((warning) => warning && warning.code !== 'ATTACHMENTS_UNAVAILABLE')
          : warnings;
        const truncatedWarnings = (att && att.warningsTruncated > 0 ? att.warningsTruncated : 0)
          + (r.warningsTruncated > 0 ? r.warningsTruncated : 0);
        const HeroIcon = tone === 'success' ? SuccessIcon : (tone === 'warn' ? WarnIcon : ErrorIcon);
        return h('div', { className: 'dsi-stack' },
          h('div', { className: `dsi-result-hero dsi-tone-${tone}`, role: 'status' },
            h(HeroIcon, { size: 28 }),
            h('div', { className: 'dsi-result-hero-text' },
              h('div', { className: 'dsi-result-title' }, heading),
              r.ok ? h('div', { className: 'dsi-result-summary' }, t('result.counts', { imported: importedCount, failed: failedCount })) : null
            )
          ),
          r.ok && r.workspace ? h('div', { className: 'dsi-ws-card' },
            h('div', { className: 'dsi-ws-card-head' },
              h('span', { className: 'dsi-ws-card-title' }, r.workspace.title || t('workspace.untitled')),
              h('span', { className: r.workspace.createdByImport ? 'dsi-badge dsi-badge-success' : 'dsi-badge dsi-badge-neutral' },
                r.workspace.createdByImport ? t('result.workspaceNew') : t('result.workspaceExisting'))
            ),
            h('code', { className: 'dsi-ws-path' }, r.workspace.mainDirectory || '')
          ) : null,
          !r.ok && r.error ? h(ErrorAlert, { t, error: r.error }) : null,
          att && att.total > 0 ? h('div', { className: 'dsi-result-section' },
            att.unavailable
              ? h('p', { className: 'dsi-note' }, t('result.attachmentsUnavailable', { count: att.total }))
              : h('div', { className: 'dsi-section-title' }, t('result.attachmentsSummary', {
                images: att.imagesRestored || 0,
                files: att.filesRestored || 0,
                missing: att.missing || 0,
                failed: att.failed || 0,
              }))
          ) : null,
          imported.length > 0 ? h('div', { className: 'dsi-result-section' },
            h('div', { className: 'dsi-section-title' }, t('result.importedTitle', { count: imported.length })),
            h('ul', { className: 'dsi-imported-list' },
              imported.map((item) => h('li', { key: item.sessionId, className: 'dsi-imported-item' },
                h('span', { className: 'dsi-imported-title' }, item.title || t('session.untitled')),
                h('code', { className: 'dsi-imported-path' }, item.sourcePath)
              ))
            )
          ) : null,
          failures.length > 0 ? h('div', { className: 'dsi-result-section' },
            h('div', { className: 'dsi-section-title' }, t('result.failedTitle', { count: failures.length })),
            h('ul', { className: 'dsi-failure-list' },
              failures.map((failure, index) => h('li', { key: failure.sessionId || `${failure.path}:${index}`, className: 'dsi-failure-item' },
                h('div', { className: 'dsi-failure-head' },
                  h('span', { className: 'dsi-failure-title' }, failure.title || t('session.untitled')),
                  h('span', { className: 'dsi-badge dsi-badge-error' }, errorLabel(t, failure.code))
                ),
                h('code', { className: 'dsi-failure-path' }, failure.path),
                failure.detail ? h('div', { className: 'dsi-failure-detail' }, failure.detail) : null
              ))
            )
          ) : null,
          visibleWarnings.length > 0 || truncatedWarnings > 0 ? h('div', { className: 'dsi-result-section' },
            visibleWarnings.length > 0
              ? h(React.Fragment, null,
                h('div', { className: 'dsi-section-title' }, t('result.warningsTitle', { count: warnings.length })),
                h('ul', { className: 'dsi-failure-list' },
                  visibleWarnings.map((warning, index) => h('li', {
                    key: `${warning && warning.code ? warning.code : 'WARN'}:${warning && warning.path ? warning.path : ''}:${index}`,
                    className: 'dsi-failure-item',
                  },
                    h('div', { className: 'dsi-failure-head' },
                      h('span', { className: 'dsi-badge dsi-badge-warn' }, errorLabel(t, warning && warning.code ? warning.code : 'INTERNAL'))
                    ),
                    warning && warning.path ? h('code', { className: 'dsi-failure-path' }, warning.path) : null,
                    warning && warning.detail ? h('div', { className: 'dsi-failure-detail' }, warning.detail) : null
                  ))
                )
              )
              : null,
            truncatedWarnings > 0
              ? h('p', { className: 'dsi-note' }, t('result.warningsTruncated', { count: truncatedWarnings }))
              : null
          ) : null,
          r.ok && importedCount > 0 ? h('p', { className: 'dsi-note' }, t('result.refreshNote')) : null
        );
      };

      const resultFooter = h(React.Fragment, null,
        h('button', {
          type: 'button',
          className: 'dsi-btn dsi-btn-ghost',
          onClick: importMore,
        }, t('result.importMore')),
        h('button', {
          type: 'button',
          className: 'dsi-btn dsi-btn-primary',
          onClick: requestClose,
        }, t('result.done'))
      );

      const body = step === 'folder' ? folderBody
        : step === 'sessions' ? sessionsBody
          : step === 'workspace' ? workspaceBody
            : renderResult();
      const footer = step === 'folder' ? folderFooter
        : step === 'sessions' ? sessionsFooter
          : step === 'workspace' ? workspaceFooter
            : resultFooter;

      const root = h('div', { className: 'dsi-root' },
        h('style', null, CSS),
        h('div', { className: 'dsi-mask', 'aria-hidden': true, onMouseDown: handleMask }),
        h('div', {
          className: 'dsi-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': titleId,
          'aria-busy': busy ? 'true' : undefined,
          tabIndex: -1,
          ref: dialogRef,
        },
          h('header', { className: 'dsi-header' },
            h('div', { className: 'dsi-heading' },
              h('h2', { id: titleId, className: 'dsi-title' }, t('dialog.title')),
              h('p', { className: 'dsi-subtitle' }, stepSubtitle)
            ),
            h('button', {
              type: 'button',
              className: 'dsi-close',
              onClick: requestClose,
              disabled: busy,
              'aria-label': t('dialog.close'),
              title: t('dialog.close'),
            }, h(CloseIcon, { size: 16 }))
          ),
          h('div', { className: 'dsi-body' }, body),
          h('footer', { className: 'dsi-footer' }, footer)
        )
      );

      const Portal = typeof props.useDocumentPortal === 'function' ? props.useDocumentPortal() : null;
      return Portal ? h(Portal, null, root) : root;
    }

    return {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-session-import: dictionaries');

        const getLocale = () => {
          try {
            const snapshot = ctx.locale.getSnapshot();
            return snapshot && typeof snapshot.active === 'string' ? snapshot.active : 'en';
          } catch (error) {
            return 'en';
          }
        };

        const refreshSessions = () => {
          try {
            const pending = typeof ctx.sessions?.refresh === 'function' ? ctx.sessions.refresh() : null;
            if (pending && typeof pending.catch === 'function') {
              pending.catch((error) => {
                try { ctx.logger.warn('dsh-session-import: session list refresh failed', error); } catch (ignore) { /* logging is best effort */ }
              });
            }
          } catch (error) {
            try { ctx.logger.warn('dsh-session-import: session list refresh failed', error); } catch (ignore) { /* logging is best effort */ }
          }
        };

        const Row = (props) => h(SettingsRow, { ...props, openModal });
        const SideAction = (props) => h(SidebarAction, { ...props, openModal });
        const OverlayHost = (props) => h(Overlay, {
          ...props,
          closeModal,
          refreshSessions,
          getLocale,
        });

        ctx.slots.inject('settings.general.group.data.item', () => ctx.slots.register({
          name: 'settings.general.group.data.item',
          id: 'dsh-session-import',
          order: 94,
          locale: NS,
        }, Row));

        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'dsh-session-import',
          order: 100,
          locale: NS,
        }, SideAction));

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-session-import',
          locale: NS,
        }, OverlayHost));
      },
    };
  },
});
