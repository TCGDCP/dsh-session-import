# dsh-session-import

在 DSH 中从本地文件夹，或从 DSH 右上角三点菜单“下载 Session 日志”导出的 ZIP，扫描 DSH 会话日志，并把选中的会话导入到已有工作区，或直接在指定目录新建工作区。

## 入口

插件加载后提供三个入口，均打开同一个四步导入对话框：

- **设置 → 通用 → 数据管理** 中的“导入 DSH 会话”一行。
- 左侧边栏底部的“导入会话”按钮。
- 对话框通过 `shell.overlay` 渲染。

## 使用

1. **选择来源**：第一步可在“文件夹扫描”和“Session 日志 ZIP”两个页签之间切换。
   - **文件夹扫描**：浏览目录、输入路径，或使用“主目录 / DSH 会话”快捷入口，然后点击“扫描此文件夹”。
   - **Session 日志 ZIP**：浏览到导出 ZIP 所在目录并点击它，或直接输入 `.zip` 路径后点击“读取 Session 日志”。也可先进入任意目录，再从列表中选择 ZIP。
2. **选择会话**：勾选需要导入的会话；默认全选，可查看标题、消息数、大小、时间、种子标记、子代理标记、附件数量与缺失数，以及扫描问题。
3. **选择工作区**：选择已有工作区，或填写/选择目录新建工作区（可选名称，也可在对话框内创建子文件夹）。
4. **查看结果**：显示导入成功与失败的条目；ZIP 导入还会显示附件恢复数量、缺失/失败数及提示。部分失败不会回滚已导入的会话，可继续导入更多。

导入时会重新生成会话 ID，把 `cwd` 指向目标工作区目录，并丢弃 `parentSession`、`origin`、`delegationDepth` 等归属信息；事件日志与种子标记（包括 seeded 会话的继承切点）按原样复制。子代理日志会作为独立会话导入，不恢复与原会话的父子关系。

## Session 日志 ZIP 支持范围

识别 `⋯` 菜单“下载 Session 日志”导出的归档布局：

- 根会话日志：`session*.jsonl`（也兼容 `.jsonl.zstd`）。
- 子代理日志：`subagents/<id>/session*.jsonl`（也兼容 `.jsonl.zstd`）。
- 图片附件：`media/<attachmentId>.<png|jpg|webp|gif>`。
- 文件附件：`files/<sha256前2位>/<sha256>/<文件名>`。
- 导出器写入的 `attachments-missing.txt` 仅作为缺失清单；其他非会话条目不会导入。

ZIP 读取完全使用 Node.js 内置模块，不会把归档解压到磁盘。支持 stored 与 deflate 压缩以及 ZIP64；会校验 CRC32、声明大小与重复条目，拒绝加密、多卷、不安全路径及不支持的压缩方法。不安全的条目路径会作为扫描问题跳过。

限制：

- ZIP 文件本身上限 512 MiB，最多 10000 个条目；单个 ZIP 条目解压上限 256 MiB，单次操作累计解压上限 1 GiB。
- 单个会话日志条目上限 64 MiB；一次扫描最多列出 500 个会话，一次导入最多 500 个日志。
- 只导入选中的会话，不自动导入未选中的子代理或会话。

## 附件恢复

- **文件夹导入**保持原有行为：只导入日志，不复制附件。
- **ZIP 导入**会尝试把所选会话日志引用的图片与文件附件恢复到当前 DSH 的附件存储。同一附件只恢复一次；只有被选中日志引用的附件才会处理。
- 恢复前会校验附件引用的 SHA-256、声明字节数、保存后的附件 ID（以及文件名），并拒绝损坏或不完整的条目。
- 当前环境未提供附件服务时，会提示附件未恢复（`ATTACHMENTS_UNAVAILABLE`），但会话仍会导入。
- ZIP 中缺少附件、附件损坏或保存失败时，只记录附件提示，不阻断会话导入，也不会回滚已导入的会话。
- DSH 的图片附件存储可能会对图片做归一化。如果保存后的 ID 或文件名与日志引用不一致，会给出 `ATTACHMENT_ID_MISMATCH` 提示，该附件不计为已恢复；会话本身仍会导入。
- 附件提示最多显示 200 条，超出部分会显示截断数量。

## 其他支持范围与限制

- 仅支持 DSH v4 会话日志（`session*.jsonl` 或 `.jsonl.zstd`）；其他版本会作为问题报告。
- 文件夹扫描时单文件上限 64 MiB、解压后上限 256 MiB；扫描会跳过 `node_modules`、`.git` 等常见大目录，遇到限制时会给出提示。
- 导入前会完整校验所选日志；语义或存储层仍失败的条目会出现在失败列表中，不影响其他条目。
- 需要 DSH `^0.4.0-rc.1` 与 Node.js 22 或更高版本。
- 所有接口仅由本机已登录的 DSH 页面调用，用于读写本机文件与会话。

## 安装

在 DSH 的 **Plugins → Add plugin** 中安装，然后在 Plugins 中确认已启用。该对话框是输入框，不是文件选择器，可填写以下三种地址之一：

- **GitHub 仓库地址**（需要本机可运行 `git`）：
  `https://github.com/TCGDCP/dsh-session-import`
- **GitHub tarball 地址**（不需要 `git`）：
  `https://github.com/TCGDCP/dsh-session-import/archive/refs/heads/main.tar.gz`
- **本地目录路径**：从 GitHub 下载源码 ZIP 并解压后，填写解压目录的绝对路径（该目录中直接包含 `package.json`、`index.js`、`client.js`）。填写的是解压后的文件夹，不是 ZIP 文件本身。

安装后可从上述任一入口打开导入对话框。

### Windows 安装说明

Windows 上通过 GitHub 仓库地址安装时，DSH 会调用 `git ls-remote` 解析仓库。如果系统未安装 Git，或 `git` 未加入 PATH，会出现类似错误：

```text
[ERR_PNPM_GIT_RESOLVE_FAILED] Failed to resolve git dependency "https://github.com/TCGDCP/dsh-session-import": git ls-remote failed: 'git' 不是内部或外部命令，也不是可运行的程序或批处理文件。
```

任选以下一种方式解决：

1. **安装 Git for Windows（推荐）**

   在 PowerShell 中执行：

   ```powershell
   winget install --id Git.Git -e --source winget
   ```

   也可以从 <https://git-scm.com/download/win> 下载安装。安装完成后**完全退出并重启 DSH**，让新进程继承包含 Git 的 PATH；在新终端运行 `git --version` 确认可用后，再在 **Plugins → Add plugin** 中重试 GitHub 仓库地址。

2. **改用 tarball 地址（不安装 Git）**

   在 **Plugins → Add plugin** 中填写：

   ```text
   https://github.com/TCGDCP/dsh-session-import/archive/refs/heads/main.tar.gz
   ```

   该方式通过 HTTPS 下载源码压缩包，不会调用 `git`。

3. **使用本地目录**

   从 GitHub 下载源码 ZIP 并解压，在 **Plugins → Add plugin** 中填写解压目录的绝对路径，例如：

   ```text
   C:\Users\<用户名>\Downloads\dsh-session-import-main
   ```

报错末尾出现的 `git config --global url."git@github.com:".insteadOf ...` 提示针对 SSH 传输，不适用于“系统找不到 `git`”的情况。
