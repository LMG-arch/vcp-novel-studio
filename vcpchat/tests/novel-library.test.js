const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    NovelLibraryService,
    EDIT_MARKER_START,
    USER_EDIT_LOG_FILE,
    TIMELINE_DATA_FILE,
    normalizeTimelineData,
} = require('../modules/services/novelLibraryService');
const { NovelAgentChatService } = require('../modules/services/novelAgentChatService');
const novelHandlers = require('../modules/ipc/novelHandlers');
const allowlist = require('../modules/shared/embeddedAppAllowlist');
const WINDOW_APP_IDS = require('../modules/services/windowAppIds');
const { describeApis } = require('../preloads/core/registry');

function createTempRoot() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'vcp-novel-test-'));
}

test('NovelLibraryService 拒绝路径遍历、隐藏名与只读快照修改，且不存在删除方法', async () => {
    const tmpRoot = createTempRoot();
    try {
        const svc = new NovelLibraryService({ rootDir: tmpRoot });
        assert.equal(typeof svc.deleteBook, 'undefined');
        assert.equal(typeof svc.deleteFile, 'undefined');

        await assert.rejects(() => svc.createBook({ title: '../escape' }), /非法|相对路径/);
        await assert.rejects(() => svc.createBook({ title: '.hidden' }), /隐藏前缀/);

        await svc.createBook({ title: '测试道途', genre: '仙侠玄幻' });
        await assert.rejects(() => svc.readBookFile('测试道途', '../../secret.txt'), /非法相对路径/);
        await assert.rejects(() => svc.readBookFile('测试道途', 'C:/Windows/win.ini'), /非法相对路径/);
        await assert.rejects(() => svc.saveBookFile('测试道途', '快照备份/test.md', 'overwrite'), /只读/);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('NovelLibraryService 完整建书、读写留痕备注、分支时间线同步与角色章节创建', async () => {
    const tmpRoot = createTempRoot();
    try {
        const svc = new NovelLibraryService({ rootDir: tmpRoot });
        const book = await svc.createBook({
            title: '沧海问剑测试',
            genre: '仙侠玄幻',
            summary: '测试简介',
            withSampleData: true,
        });
        assert.equal(book.title, '沧海问剑测试');
        assert.ok(book.characterCount >= 2);
        assert.ok(book.timelineNodeCount >= 4);
        assert.ok(book.chapterCount >= 1);

        // 读取并保存文档（含快照与文末可剥离备注）
        const orig = await svc.readBookFile('沧海问剑测试', '00_世界观与核心设定.md');
        assert.ok(orig.content.includes('核心规则'));

        const saved = await svc.saveBookFile('沧海问剑测试', '00_世界观与核心设定.md', `${orig.content}\n补充灵气规则。`, {
            summary: '补充灵气消耗规则',
            createSnapshot: true,
        });
        assert.ok(saved.snapshotPath && saved.snapshotPath.startsWith('快照备份/'));
        assert.ok(saved.content.includes(EDIT_MARKER_START));
        assert.ok(saved.content.includes('补充灵气消耗规则'));

        // 检查修改记录队列自动入队
        const logs = await svc.listEditLogs('沧海问剑测试');
        assert.equal(logs.length, 1);
        assert.equal(logs[0].status, 'pending');
        assert.equal(logs[0].filePath, '00_世界观与核心设定.md');

        // 保存时间线 JSON 并同步生成文本表格
        const ws = await svc.getBookWorkspace('沧海问剑测试');
        ws.timeline.nodes.push({
            id: 'n-test-branch',
            title: '东海夜渡',
            timeLabel: '元历四年·夏',
            location: '东海渡口',
            branchId: 'shadow',
            parentId: 'n-4',
            mergeToId: null,
            isMajor: true,
            characters: ['沈砚', '谢无咎'],
            cause: '云州事了，乘夜船南下',
            description: '船上偶遇神秘海商',
            outcome: '获得海图残卷',
            chapterRef: '第010章',
        });
        const tlRes = await svc.saveTimeline('沧海问剑测试', ws.timeline, '新增分支节点东海夜渡');
        assert.ok(tlRes.markdown.includes('东海夜渡'));
        assert.ok(tlRes.markdown.includes('★ 东海夜渡'));

        // 新建角色（含物品得失与功法账本）和章节
        const charRes = await svc.createCharacter('沧海问剑测试', {
            name: '苏暮雪',
            role: '盟友',
            faction: '南海剑阁',
            summary: '外冷内热，寻师姐下落。',
        });
        assert.equal(charRes.relPath, '角色档案/苏暮雪.md');
        assert.ok(charRes.content.includes('已失去 / 消耗 / 损毁物品记录'));
        assert.ok(charRes.content.includes('技能与功法账本'));

        const chapRes = await svc.createChapter('沧海问剑测试', { title: '海雾初起' });
        assert.match(chapRes.relPath, /^正文\/第002章_海雾初起\.md$/);

        // 模拟阅读时直接改写正文某一段文字且留空摘要：必须写入并解析出真实的改动前/后文字段落
        const chapUpdated = chapRes.content.replace(
            '（在此书写本章正文，保持短段落呼吸排版…）',
            '夜潮翻涌间，沈砚隔窗望见东海灯塔熄灭了第三盏铜灯。'
        );
        const chapSaved = await svc.saveBookFile('沧海问剑测试', chapRes.relPath, chapUpdated);
        assert.ok(chapSaved.content.includes('改动前：（在此书写本章正文，保持短段落呼吸排版…）'));
        assert.ok(chapSaved.content.includes('改动后：夜潮翻涌间，沈砚隔窗望见东海灯塔熄灭了第三盏铜灯。'));
        assert.equal(chapSaved.content.includes('插件内编辑前版本'), false);
        assert.equal(chapSaved.changes.length, 1);
        assert.equal(chapSaved.changes[0].before, '（在此书写本章正文，保持短段落呼吸排版…）');
        assert.equal(chapSaved.changes[0].after, '夜潮翻涌间，沈砚隔窗望见东海灯塔熄灭了第三盏铜灯。');

        const logsAfterChap = await svc.listEditLogs('沧海问剑测试');
        const chapLog = logsAfterChap.find(l => l.filePath === chapRes.relPath && l.action === '修改文档');
        assert.ok(chapLog);
        assert.equal(chapLog.changes.length, 1);
        assert.equal(chapLog.changes[0].before, '（在此书写本章正文，保持短段落呼吸排版…）');
        assert.equal(chapLog.changes[0].after, '夜潮翻涌间，沈砚隔窗望见东海灯塔熄灭了第三盏铜灯。');

        // 支持分卷子目录建章，并计入总章数、分卷清单、中文卷序排列与全书搜索
        await svc.createChapter('沧海问剑测试', {
            title: '云州起风',
            volume: '第二卷_云州风雪',
        });
        const volChapRes = await svc.createChapter('沧海问剑测试', {
            title: '青崖雷劫',
            volume: '第一卷_潜龙出渊',
        });
        assert.match(volChapRes.relPath, /^正文\/第一卷_潜龙出渊\/第004章_青崖雷劫\.md$/);

        const wsAfterVol = await svc.getBookWorkspace('沧海问剑测试');
        assert.ok(wsAfterVol.book.chapterCount >= 4);
        assert.ok(wsAfterVol.outline.volumes.includes('第一卷_潜龙出渊'));
        assert.ok(wsAfterVol.outline.volumes.indexOf('第一卷_潜龙出渊') < wsAfterVol.outline.volumes.indexOf('第二卷_云州风雪'));
        assert.equal(
            wsAfterVol.outline.chapters.find(c => c.relPath === volChapRes.relPath)?.volume,
            '第一卷_潜龙出渊'
        );

        const searchRes = await svc.searchBookContent('沧海问剑测试', '灵气消耗规则');
        assert.ok(searchRes.totalFilesMatched >= 1);
        assert.ok(searchRes.results.some(r => r.relPath === '00_世界观与核心设定.md' && r.matches.length >= 1));

        // 删掉时间线节点时清除悬空引用并保存自洽
        wsAfterVol.timeline.nodes = wsAfterVol.timeline.nodes.filter(n => n.id !== 'n-4');
        const cleanedTl = await svc.saveTimeline('沧海问剑测试', wsAfterVol.timeline, '删除节点 n-4');
        const orphan = cleanedTl.timeline.nodes.find(n => n.id === 'n-test-branch');
        assert.equal(orphan.parentId, null);

        // 自定义封面保存、格式拒绝、以及恢复默认（不物理删除任何文件）
        const fakePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        await assert.rejects(() => svc.setBookCover('沧海问剑测试', { coverDataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }), /仅支持上传/);
        const withCover = await svc.setBookCover('沧海问剑测试', { coverDataUrl: fakePng });
        assert.equal(withCover.coverImage, 'cover.png');
        assert.ok(withCover.coverImageUrl && withCover.coverImageUrl.startsWith('file://'));

        const resetCover = await svc.setBookCover('沧海问剑测试', { resetDefault: true });
        assert.equal(resetCover.coverImage, null);
        assert.equal(resetCover.coverImageUrl, null);

        // 核销修改记录状态
        const logs2 = await svc.listEditLogs('沧海问剑测试');
        assert.ok(logs2.length >= 4);
        const updatedLogs = await svc.markEditLogsStatus('沧海问剑测试', [logs2[0].id], true, '惊鸿已同步');
        assert.equal(updatedLogs.find(l => l.id === logs2[0].id).status, 'synced');

        const rawLogFile = await svc.readBookFile('沧海问剑测试', USER_EDIT_LOG_FILE);
        assert.ok(rawLogFile.content.includes('[已由惊鸿整理同步'));
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('小说书库插件宿主注册、Preload 暴露与静态资源完整无缺', () => {
    assert.equal(WINDOW_APP_IDS.NOVEL, 'novel');
    const allowEntry = allowlist.get('open-novel-window');
    assert.deepEqual(allowEntry, { action: 'open-novel-window', page: 'Novelmodules/novel.html' });

    const apis = describeApis();
    const novelApis = apis.filter(a => a.domain === 'novel');
    const queryApis = novelApis.filter(a => a.kind === 'query');
    const subApis = novelApis.filter(a => a.kind === 'subscription');
    assert.ok(queryApis.length >= 14);
    assert.ok(subApis.some(a => a.name === 'onNovelAgentChatStream'));
    for (const item of novelApis) {
        assert.deepEqual(item.roles, ['utility', 'chat']);
    }
    assert.equal(novelHandlers.CHANNELS.length, queryApis.length);

    const root = path.resolve(__dirname, '..');
    for (const f of ['Novelmodules/novel.html', 'Novelmodules/novel.css', 'Novelmodules/novel.js']) {
        assert.ok(fs.existsSync(path.join(root, f)), `缺少文件 ${f}`);
    }
});

test('novelHandlers IPC 守卫只放行合法应用页面并打通全链路调用', async () => {
    const tmpRoot = createTempRoot();
    const handlers = new Map();
    const mockIpcMain = {
        handle(ch, fn) { handlers.set(ch, fn); },
        removeHandler(ch) { handlers.delete(ch); },
    };
    const rootDir = path.resolve(__dirname, '..');
    const novelUrl = `file:///${path.join(rootDir, 'Novelmodules', 'novel.html').replace(/\\/g, '/')}`;
    const evilUrl = 'https://evil.example.com/attack.html';

    const makeEvent = (url, { topFrame = true, type = 'window' } = {}) => {
        const frame = { url, detached: false };
        return {
            senderFrame: topFrame ? frame : { url, detached: false },
            sender: {
                isDestroyed: () => false,
                getType: () => type,
                getURL: () => url,
                mainFrame: frame,
            },
        };
    };

    try {
        novelHandlers.initialize({
            ipcMain: mockIpcMain,
            rootDir: tmpRoot,
            getMainWindow: () => null,
        });

        // 1. 拒绝未授权页面、子 frame 或非 window 发送者
        const denied = await handlers.get('novel:list-books')(makeEvent(evilUrl));
        assert.equal(denied.success, false);
        assert.match(denied.error, /无权/);

        const deniedSubFrame = await handlers.get('novel:list-books')(makeEvent(novelUrl, { topFrame: false }));
        assert.equal(deniedSubFrame.success, false);
        assert.match(deniedSubFrame.error, /无权/);

        const deniedWebview = await handlers.get('novel:list-books')(makeEvent(novelUrl, { type: 'webview' }));
        assert.equal(deniedWebview.success, false);
        assert.match(deniedWebview.error, /无权/);

        // 2. 合法 Novelmodules/novel.html 页面全流程闭环
        const validEvt = makeEvent(novelUrl);
        const created = await handlers.get('novel:create-book')(validEvt, {
            title: '星海问道',
            genre: '科幻',
            withSampleData: true,
        });
        assert.equal(created.success, true);
        assert.equal(created.data.title, '星海问道');

        const listed = await handlers.get('novel:list-books')(validEvt);
        assert.equal(listed.success, true);
        assert.equal(listed.data.length, 1);

        const ws = await handlers.get('novel:get-workspace')(validEvt, '星海问道');
        assert.equal(ws.success, true);
        assert.ok(ws.data.timeline.nodes.length >= 4);

        const saved = await handlers.get('novel:save-file')(
            validEvt,
            '星海问道',
            'README_看板.md',
            '# 星海问道\n\n测试更新内容。',
            { summary: 'IPC测试更新看板' }
        );
        assert.equal(saved.success, true, saved.error);
        assert.equal(saved.data.logEntry.status, 'pending');

        const readBack = await handlers.get('novel:read-file')(validEvt, '星海问道', 'README_看板.md');
        assert.equal(readBack.success, true);
        assert.ok(readBack.data.content.includes('测试更新内容'));

        const searchIpc = await handlers.get('novel:search-book')(validEvt, '星海问道', '星海问道');
        assert.equal(searchIpc.success, true);
        assert.ok(searchIpc.data.results.length >= 1);

        const deniedSearch = await handlers.get('novel:search-book')(makeEvent(evilUrl), '星海问道', 'test');
        assert.equal(deniedSearch.success, false);
        assert.match(deniedSearch.error, /无权/);

        const fakePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        const coverIpc = await handlers.get('novel:set-book-cover')(validEvt, '星海问道', { coverDataUrl: fakePng });
        assert.equal(coverIpc.success, true);
        assert.equal(coverIpc.data.coverImage, 'cover.png');
        const deniedCover = await handlers.get('novel:set-book-cover')(makeEvent(evilUrl), '星海问道', { resetDefault: true });
        assert.equal(deniedCover.success, false);
        assert.match(deniedCover.error, /无权/);

        const deniedChat = await handlers.get('novel:agent-chat')(makeEvent(evilUrl), { messages: [{ role: 'user', content: 'hi' }] });
        assert.equal(deniedChat.success, false);
        assert.match(deniedChat.error, /无权/);

        const agentsRes = await handlers.get('novel:list-agents')(validEvt);
        assert.equal(agentsRes.success, true);
        assert.ok(Array.isArray(agentsRes.data));
    } finally {
        novelHandlers.dispose();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('NovelAgentChatService 自动置顶惊鸿人设并正确解析流式 SSE 对话响应', async () => {
    const tmpBox = createTempRoot();
    try {
        const agentDir = path.join(tmpBox, 'Agent');
        const avatarDir = path.join(tmpBox, 'image', 'AgentAvatar');
        fs.mkdirSync(agentDir, { recursive: true });
        fs.mkdirSync(avatarDir, { recursive: true });
        fs.writeFileSync(path.join(tmpBox, 'agent_map.json'), JSON.stringify({ 惊鸿: 'Jinghong.txt' }), 'utf8');
        fs.writeFileSync(path.join(agentDir, 'Jinghong.txt'), '你是温和共情的小说搭档惊鸿。[[惊鸿的日记本::20]]', 'utf8');
        fs.writeFileSync(path.join(avatarDir, 'Jinghong_01.jpg'), 'fakejpg');

        let capturedBody = null;
        const sseChunks = [
            'data: {"choices":[{"delta":{"reasoning_content":"梳理情节中"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"改动建议：<revise>风雪更急了。"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"</revise>"}}]}\n\n',
            'data: [DONE]\n\n',
        ];
        const fakeFetch = async (_url, init) => {
            capturedBody = JSON.parse(init.body);
            const enc = new TextEncoder();
            let idx = 0;
            return {
                ok: true,
                headers: { get: () => 'text/event-stream; charset=utf-8' },
                body: {
                    getReader() {
                        return {
                            async read() {
                                if (idx >= sseChunks.length) return { done: true, value: undefined };
                                return { done: false, value: enc.encode(sseChunks[idx++]) };
                            },
                        };
                    },
                },
            };
        };

        const chatSvc = new NovelAgentChatService({
            readSettings: async () => ({ vcpServerUrl: 'http://127.0.0.1:6005', vcpApiKey: 'test-key' }),
            getLocalAgents: async () => [{ id: 'nova-1', name: 'Nova', systemPrompt: '{{Nova}}', model: 'VCPModelAuto' }],
            getCachedModels: () => [{ id: 'gemini-3-flash', name: 'Gemini 3 Flash' }],
            vcptoolboxDir: tmpBox,
            fetchImpl: fakeFetch,
        });

        const agents = await chatSvc.listAgents();
        assert.equal(agents[0].name, '惊鸿');
        assert.ok(agents[0].avatarUrl && agents[0].avatarUrl.startsWith('file://'));

        const models = chatSvc.listModels();
        assert.equal(models[0].id, 'VCPModelAuto');
        assert.ok(models.some(m => m.id === 'gemini-3-flash'));

        const streamed = [];
        const reasonings = [];
        const result = await chatSvc.runRevisionChat({
            agentId: 'vcptoolbox:惊鸿',
            model: 'gemini-3-flash',
            bookMeta: { title: '沧海问剑', genre: '仙侠玄幻' },
            relPath: '正文/第001章.md',
            selectedText: '雪停了。',
            contextBefore: '天色渐暗，',
            contextAfter: '少年起身拔剑。',
            messages: [{ role: 'user', content: '润色这句。' }],
        }, {
            onChunk: c => streamed.push(c),
            onReasoning: r => reasonings.push(r),
        });

        assert.equal(streamed.join(''), '改动建议：<revise>风雪更急了。</revise>');
        assert.equal(reasonings.join(''), '梳理情节中');
        assert.equal(result.agentName, '惊鸿');
        assert.ok(capturedBody.messages[0].content.includes('[[VCPToolUse=Forbidden]]'));
        assert.ok(capturedBody.messages[0].content.includes('雪停了。'));
        assert.ok(capturedBody.messages[0].content.includes('{{惊鸿}}'));
    } finally {
        fs.rmSync(tmpBox, { recursive: true, force: true });
    }
});

test('NovelLibraryService 自动兼容 mainAxis/darkLines/futureAnchors 等异构时间线结构并准确统计节点数', async () => {
    const tmpRoot = createTempRoot();
    try {
        const svc = new NovelLibraryService({ rootDir: tmpRoot });
        await svc.createBook({
            title: '长夜编年史测试',
            genre: '诡秘悬疑',
            author: '作者',
            withSampleData: false,
        });

        const altPayload = {
            meta: { book: '长夜编年史测试', version: '2026-12-15' },
            mainAxis: [
                {
                    id: 'hist_01',
                    year: 1100,
                    label: '古历秘契初立',
                    type: '历史锚点',
                    details: '远古盟誓形成源头。',
                },
                {
                    id: 'ch01',
                    year: 1349,
                    date: '秋夜',
                    label: '第01章《初入迷雾》',
                    type: '主线节点',
                    chapter: 1,
                    pov: '林默',
                    location: '雾港钟楼',
                    keyEvents: ['收到神秘怀表', '初见守灯人'],
                    characters: ['林默', '守灯人'],
                    causality: '怀表共鸣 → 卷入雾港旧案',
                },
                {
                    id: 'ch02_04',
                    year: 1349,
                    date: '三日后',
                    label: '第02-04章《煤栈追索》',
                    type: '主线节点',
                    chapter: '2-4',
                    location: '七号码头',
                    keyEvents: ['查明账本暗记'],
                    characters: ['林默'],
                    causality: '破译暗记 → 锁定暗庄',
                },
            ],
            darkLines: [
                {
                    id: 'dl_shadow',
                    label: '黑夜暗桩线',
                    nodes: ['ch01', 'ch03', 'ch02_04'],
                    description: '林默暗查港口走私与守灯人背后旧誓。',
                },
            ],
            futureAnchors: [
                { year: 1358, label: '终幕决战启封' },
            ],
        };

        await fs.promises.writeFile(
            path.join(tmpRoot, '长夜编年史测试', TIMELINE_DATA_FILE),
            JSON.stringify(altPayload, null, 2),
            'utf8'
        );

        const books = await svc.listBooks();
        const item = books.find(b => b.title === '长夜编年史测试');
        assert.equal(item.timelineNodeCount, 5);

        const ws = await svc.getBookWorkspace('长夜编年史测试');
        assert.equal(ws.timeline.branches.length, 2);
        assert.equal(ws.timeline.nodes.length, 5);

        const ch1 = ws.timeline.nodes.find(n => n.id === 'ch01');
        assert.equal(ch1.parentId, 'hist_01');
        assert.equal(ch1.cause, '怀表共鸣');
        assert.equal(ch1.outcome, '卷入雾港旧案');
        assert.ok(ch1.description.includes('收到神秘怀表'));
        assert.equal(ch1.chapterRef, '第1章');

        const arc = ws.timeline.nodes.find(n => n.id === 'dl_shadow-arc');
        assert.equal(arc.branchId, 'dl_shadow');
        assert.equal(arc.parentId, 'ch01');
        assert.equal(arc.mergeToId, 'ch02_04');
        assert.ok(arc.characters.includes('林默'));

        const fut = ws.timeline.nodes.find(n => n.timeLabel.includes('1358'));
        assert.equal(fut.isMajor, true);
        assert.equal(fut.parentId, 'ch02_04');

        // 通用 { events: [...] } 兜底转换与手动拖拽坐标 (x, y) 持久化测试
        const genericTl = normalizeTimelineData({
            events: [{ id: 'e1', year: 2026, title: '星门重启', characters: ['周航'], x: 340, y: 185 }],
        }, '星海档案');
        assert.equal(genericTl.nodes.length, 1);
        assert.equal(genericTl.nodes[0].title, '星门重启');
        assert.equal(genericTl.nodes[0].timeLabel, '2026年');
        assert.equal(genericTl.nodes[0].x, 340);
        assert.equal(genericTl.nodes[0].y, 185);

        const posTarget = ws.timeline.nodes[0];
        posTarget.x = 512;
        posTarget.y = 268;
        const savedPos = await svc.saveTimeline('长夜编年史测试', ws.timeline, '手动调整节点位置');
        assert.equal(savedPos.timeline.nodes.find(n => n.id === posTarget.id).x, 512);
        assert.equal(savedPos.timeline.nodes.find(n => n.id === posTarget.id).y, 268);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
