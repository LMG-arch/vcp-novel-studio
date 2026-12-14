# VCP Novel Studio（竹轩藏书阁 · 小说书库与「惊鸿」创作搭档）

一套专为 **VCPChat + VCPToolBox** 打造的小说全流程本地仓库应用与垂直写作 Agent 模板。  
包含宋风竹轩 3D 藏书阁书架、可交互思维导图分支时间线、书内划词浮动对话改稿小窗，以及经过完整体系化工程打磨的「惊鸿」创作搭档人设模板（已过滤全部个人配置、密钥与私密数据）。

---

## 核心特性

### 1. 竹轩宋韵 3D 藏书阁
- **双套古风氛围**：支持「昼轩晴岚（水榭竹影晨光宣纸）」与「月夜竹轩（青黛竹月清辉）」一键切换并记忆偏好；
- **博古架陈设**：半卷湘妃竹帘、宋式直棂透光格窗、沉香乌木挂匾、层板端景青瓷插花与平叠线装旧卷；
- **3D 线装典籍**：默认竖直陈列显露题签书脊与顶部书页切面，悬停时整册平直抽出一半展露暗纹封面，点开后翻页入库。

### 2. 单书全维仓库与「防吃书」账本
- 按书目独立管理，拒绝混放，且**代码层不暴露任何物理删除接口**（旧版本改前可一键存快照至 `快照备份/`）；
- 每本书统一内置：全书看板、世界观铁律、人物总览、**一人一档角色档案（详细追踪当前持有物品来源、已失去/消耗/损毁物品方式与去向、技能功法与代价、资金余量及信息差底牌）**、伏笔台账、器物图鉴、势力地理与物价、马甲信息差与命名防撞表。

### 3. 思维导图式分支时间线（SVG 交互导图）
- 支持按分支、按人物联动高亮及仅看重大节点过滤；
- 支持画布拖拽缩放，点击任意节点打开详情抽屉，直接在线编辑时间点、地点、人物、前因/经过/后果并顺延新节点或拉出暗线/如果线分支；
- 保存 `03_时间线数据.json` 时自动同步重生成人类可读的 `03_时间线.md`。

### 4. 书内划词浮动胶囊 + Agent 协同改稿小窗
- 在单书阅读视图与双栏/源码编辑框内选中文字即可唤起浮动操作条（`与 Agent 对话修改 / 润色 / 扩写 / 查吃书`）；
- 小窗支持自由拖拽悬浮与右侧三栏无遮挡并排停靠，默认置顶推荐**「惊鸿」**并可切换其他已配置 Agent 与模型；
- 流式对话自动结合前后各 800 字上下文，解析 `<revise>...</revise>` 生成可微调草稿，支持**「填入编辑器对比（自动双栏高亮与预填备注）」**及**「一键替换并落盘」**（自动写入文末可剥离备注与 `11_用户修改记录.md`）。

---

## 目录结构

```text
vcp-novel-studio/
├── vcpchat/                              # VCPChat 小说书库插件源码与宿主接入补丁
│   ├── Novelmodules/                     # 前端三视图 UI（novel.html / novel.css / novel.js）
│   ├── modules/
│   │   ├── services/
│   │   │   ├── novelLibraryService.js    # 书库安全读写、文末备注、快照与分支时间线服务
│   │   │   └── novelAgentChatService.js  # Agent 聚合与划词流式改稿对话服务
│   │   └── ipc/novelHandlers.js          # 带页面来源校验的 15 路 IPC 桥接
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
