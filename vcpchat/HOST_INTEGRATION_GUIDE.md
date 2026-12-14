# VCPChat 宿主接入指南

本仓库中 `vcpchat/` 目录下包含了完整独立的小说书库前后端新增文件，以及一份仅针对宿主接线文件的最小化增量补丁 `host-integration.patch`。

## 1. 复制新增模块文件

将本仓库 `vcpchat/` 下的以下目录与文件按相同路径复制至你的 `VCPChat` 项目根目录：
- `Novelmodules/`（含 `novel.html`、`novel.css`、`novel.js`）
- `modules/services/novelLibraryService.js`
- `modules/services/novelAgentChatService.js`
- `modules/ipc/novelHandlers.js`
- `preloads/api/novel.js`
- `tests/novel-library.test.js`

## 2. 应用宿主接线补丁

在你的 `VCPChat` 仓库根目录先预览补丁内容：

```bash
git apply --check /path/to/vcp-novel-studio/vcpchat/host-integration.patch
```

确认无冲突后应用：

```bash
git apply /path/to/vcp-novel-studio/vcpchat/host-integration.patch
```

该补丁仅涉及以下 6 处轻量注册：
1. `modules/services/windowAppIds.js`：新增 `NOVEL: 'novel'`；
2. `modules/shared/embeddedAppAllowlist.js`：放行 `open-novel-window` -> `Novelmodules/novel.html`；
3. `modules/ipc/desktopHandlers.js`：注册小说书库独立子窗实例与 `WINDOW_APP_IDS.NOVEL` 生命周期；
4. `modules/trayManager.js`：在托盘与侧边栏 `VCHAT_APPS` 注册「小说书库」（支持左键嵌入式标签页打开，右键独立窗口）；
5. `main.js`：初始化 `novelHandlers`，传入 `readSettings`、`getLocalAgents` 与 `getCachedModels`；
6. `scripts/check-ui-applications.mjs`：将 `Novelmodules` 纳入前端工程 UI 门禁扫描白名单。

## 3. 验收测试（在 VCPChat 根目录执行）

```bash
node --test tests/novel-library.test.js
npm run check:ui-applications
```
