# VCP Novel Studio（竹轩藏书阁 · 小说书库与「惊鸿」创作搭档）

一套专为 **VCPChat + VCPToolBox** 打造的小说全流程本地仓库应用与垂直写作 Agent 模板。  
包含宋风竹轩 3D 藏书阁书架、可交互思维导图分支时间线、书内划词浮动对话改稿小窗，以及经过完整体系化工程打磨的「惊鸿」创作搭档人设模板（已过滤全部个人配置、密钥与私密数据）。

---

## 核心特性

### 1. 竹轩藏书阁 · 立体书架与古代竹简书桌双形态
- **双套古风氛围**：支持「昼轩晴岚（水榭竹影晨光宣纸）」与「月夜竹轩（青黛竹月清辉）」一键切换并记忆偏好；
- **双陈列形态（「立体书架 ↔ 竹简书桌」）**：
  - **立体书架**：半卷湘妃竹帘、宋式直棂透光格窗、沉香乌木挂匾与层板端景青瓷插花，3D 线装典籍悬停平直抽出一半展露封面；
  - **竹简书桌**：重塑古代长木书案（四角回纹铜角、冰盘沿、三足铜香炉青瓷花插、八角端溪石砚、白玉笔山狼毫、汝窑洗笔与底案素简书刀），作品化作老蜜蜡竹/青竹/沉香竹卷，右侧由物理分立的竹片阵列逐列承载竖排文字（著·旨·续·帙·启，纯正右起左行竖书列项排版，告别横排书页感）；自定义封面化作卷侧锦帛画签；
- **自定义封面与丝滑全屏展页**：创建与编辑书籍支持上传自定义封面图（PNG/JPG/WEBP）或一键恢复默认宋韵封皮；点开书籍/竹简后书页从原位置直接平滑放大铺满全屏（竹简模式下为竹简片列阵铺席入库），并发完成工作区准备并柔和显字，无中途硬顿；工作区阅读栏亦可选一键切换「简卷竖排」阅读排版；

### 2. 单书全维仓库、分卷折叠与全书搜索
- 按书目独立管理，拒绝混放，且**代码层不暴露任何物理删除接口**（旧版本改前可一键存快照至 `快照备份/`）；
- **可收起左侧大目录 & 分卷折叠**：支持整个目录侧栏一键收起/展开、7 大目录分组自由折叠与「全收 / 全展」，正文章节支持分卷子目录与中文卷序排列（`第一卷 < 第二卷`），各卷单独收起，建章可选已有或新建分卷；
- **目录过滤 + 全书全文搜索**：目录模式即时过滤标题并自动展开命中卷组；切换「全文」模式即可检索全书正文、设定与人物档案，点击命中行片段直接定位跳转；
- 每本书统一内置：全书看板、世界观铁律、人物总览、**一人一档角色档案（详细追踪当前持有物品来源、已失去/消耗/损毁物品方式与去向、技能功法与代价、资金余量及信息差底牌）**、伏笔台账、器物图鉴、势力地理与物价、马甲信息差与命名防撞表。

### 3. 思维导图式分支时间线（SVG 交互导图）
- 支持按分支、按人物联动高亮及仅看重大节点过滤；
- 支持画布拖拽缩放，点击任意节点在固定底栏抽屉在线编辑时间点、地点、人物、前因/经过/后果并顺延或拉出分支；
- **安全删点与撤回**：支持卡片快捷删除与抽屉底栏删除，自动将后继子节点接回前驱父节点并清理悬空合流引用，配套工具栏「撤回」步退；
- 保存 `03_时间线数据.json` 时自动同步重生成人类可读的 `03_时间线.md`。

### 4. 阅读页原地直接改字、划词改稿小窗与修改段落对照
- **阅读时直接修改文字**：阅读视图下支持**双击段落 / 悬停浮标「✎ 改此段」/ 顶栏「阅读直改」单击切换 / 划词「✏️ 直接改字」**四种原地修改入口及文末一键续写，修改即时更新渲染并可 `Ctrl+S` 一键落盘；
- **改动前后段落对照直观显示**：保存文件时后端自动按行对比前版正文本体，在**文件文末备注**、**`11_用户修改记录.md`** 以及插件**「修改记录」视图卡片**中直接展示每一处修改的位置与**改动前/改动后文字段落红绿亮色 Diff 对照**（附「定位到文件」快捷跳转，并一并带入致「惊鸿」整理摘要）；
- **书内划词 Agent 协同**：选中文字即可唤起浮动操作条（`直接改字 / 与 Agent 对话修改 / 润色 / 扩写 / 查吃书`），小窗支持自由拖拽或右侧并排停靠，流式生成 `<revise>` 草稿后支持双栏对比或直接替换落盘。

---

## 目录结构

```text
vcp-novel-studio/
├── vcpchat/                              # VCPChat 小说书库插件源码与宿主接入补丁
│   ├── Novelmodules/                     # 前端三视图 UI（novel.html / novel.css / novel.js）
│   ├── modules/
│   │   ├── services/
│   │   │   ├── novelLibraryService.js    # 书库分卷读写、封面存储、全文搜索与分支时间线服务
│   │   │   └── novelAgentChatService.js  # Agent 聚合与划词流式改稿对话服务
│   │   └── ipc/novelHandlers.js          # 带页面来源校验的 17 路 IPC 桥接（含 1 路流事件）
│   ├── preloads/api/novel.js             # Preload 安全接口暴露声明
│   ├── tests/novel-library.test.js       # 插件全链路单元测试与守卫契约测试
│   ├── host-integration.patch            # 宿主接线最小化增量补丁（仅 6 个入口文件）
│   └── HOST_INTEGRATION_GUIDE.md         # 详细合入与验收步骤
├── vcptoolbox-agent-template/            # VCPToolBox「惊鸿」Agent 脱敏模板与配置示例
│   ├── Agent/Jinghong.txt                # 惊鸿小说创作全流程搭档人设模板（使用 {{VarUser}}）
│   ├── agent_map.example.json            # Agent 别名映射参考
│   ├── config.env.snippet                # 称呼与日记权限配置示例（无秘钥）
│   ├── Plugin/AgentAssistant/config.example.json
│   ├── dailynote-seed/                   # 个人日常与小说设定双记忆库种子结构
│   └── image/AgentAvatar/README.md       # 头像/立绘放置说明
├── tests/repo-integrity.test.js          # 本仓库脱敏、语法与 JSON 完整性自检脚本
└── .gitignore
```

---

## 快速部署使用

### 一、部署「惊鸿」人设模板到 VCPToolBox
1. 将 `vcptoolbox-agent-template/Agent/Jinghong.txt` 复制到你的 `VCPToolBox/Agent/Jinghong.txt`；
2. 参考 `agent_map.example.json`，在 `VCPToolBox/agent_map.json` 中追加 `"惊鸿": "Jinghong.txt"`；
3. 参考 `config.env.snippet`，在 `VCPToolBox/config.env` 设置你的 `VarUser` 称呼并在 `MEMORY_READ_GRANTS` 中追加 `"惊鸿"` 与 `"惊鸿的小说设定"`（重启 `VCPToolBox` 生效）；
4. 如需使用多 Agent 协作，可参考 `Plugin/AgentAssistant/config.example.json` 配置条目，并在 `dailynote/` 放置 `dailynote-seed/` 中的种子目录结构；
5. 按 `vcptoolbox-agent-template/image/AgentAvatar/README.md` 将心仪的头像放入 `VCPToolBox/image/AgentAvatar/Jinghong_01.jpg`。

### 二、接入小说书库插件到 VCPChat
请直接查看完整接线手册：[vcpchat/HOST_INTEGRATION_GUIDE.md](vcpchat/HOST_INTEGRATION_GUIDE.md)。

### 三、仓库完整性自检
```bash
npm test
```

---

## 安全与隐私脱敏说明
本公开仓库经过严格脱敏清洗，**不包含**任何真实 API Key、`config.env`、`settings.json`、聊天数据库、个人日记正文或用户私有作品内容。小说库默认示例工作目录 `D:\小说` 可按需要自行调整。
