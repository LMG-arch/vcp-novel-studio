// modules/ipc/novelHandlers.js
// 小说书库插件（Novelmodules）的主进程 IPC 桥。
// 仅放行真实加载 Novelmodules/novel.html 或 main.html 的顶层窗口发送者。
'use strict';

const { ipcMain: defaultIpcMain } = require('electron');
const { NovelLibraryService } = require('../services/novelLibraryService');
const { NovelAgentChatService } = require('../services/novelAgentChatService');
const { createApplicationSenderGuard, resolveWindowWebContents } = require('./applicationSender');

const ALLOWED_PAGES = ['Novelmodules/novel.html', 'main.html'];

const CHANNELS = [
    'novel:list-books',
    'novel:create-book',
    'novel:get-workspace',
    'novel:read-file',
    'novel:save-file',
    'novel:search-book',
    'novel:save-timeline',
    'novel:create-character',
    'novel:create-chapter',
    'novel:update-book-meta',
    'novel:set-book-cover',
    'novel:list-edit-logs',
    'novel:mark-edit-logs',
    'novel:list-agents',
    'novel:list-models',
    'novel:agent-chat',
    'novel:agent-chat-cancel',
];

let domainIpc = null;
let serviceRef = new NovelLibraryService();
let chatServiceRef = new NovelAgentChatService();
let getMainWindow = () => null;
const activeChats = new Map();
const isAllowedSender = createApplicationSenderGuard({
    pages: ALLOWED_PAGES,
    getMainWebContents: () => resolveWindowWebContents(getMainWindow),
});

function wrap(handler) {
    return async (event, ...args) => {
        if (!isAllowedSender(event)) {
            return { success: false, error: '无权从当前页面访问小说书库接口。' };
        }
        try {
            const data = await handler(...args);
            return { success: true, data };
        } catch (error) {
            return { success: false, error: error?.message || String(error) };
        }
    };
}

function emitChatEvent(sender, payload) {
    try {
        if (sender && !sender.isDestroyed?.()) {
            sender.send('novel:agent-chat-stream', payload);
        }
    } catch {
        // 忽略窗口关闭瞬间的投递异常
    }
}

function initialize(options = {}) {
    const ipcMain = options.ipcMain || defaultIpcMain;
    domainIpc = ipcMain;
    if (options.service) serviceRef = options.service;
    else if (options.rootDir) serviceRef = new NovelLibraryService({ rootDir: options.rootDir });

    chatServiceRef = options.chatService || new NovelAgentChatService({
        readSettings: options.readSettings,
        getLocalAgents: options.getLocalAgents,
        getCachedModels: options.getCachedModels,
        vcptoolboxDir: options.vcptoolboxDir,
    });

    if (options.getMainWindow) getMainWindow = options.getMainWindow;
    else if (options.mainWindow) getMainWindow = () => options.mainWindow;

    for (const ch of CHANNELS) {
        ipcMain.removeHandler?.(ch);
    }

    ipcMain.handle('novel:list-books', wrap(() => serviceRef.listBooks()));
    ipcMain.handle('novel:create-book', wrap((payload) => serviceRef.createBook(payload)));
    ipcMain.handle('novel:get-workspace', wrap((bookId) => serviceRef.getBookWorkspace(bookId)));
    ipcMain.handle('novel:read-file', wrap((bookId, relPath) => serviceRef.readBookFile(bookId, relPath)));
    ipcMain.handle('novel:save-file', wrap((bookId, relPath, content, opts) => serviceRef.saveBookFile(bookId, relPath, content, opts)));
    ipcMain.handle('novel:search-book', wrap((bookId, query, opts) => serviceRef.searchBookContent(bookId, query, opts)));
    ipcMain.handle('novel:save-timeline', wrap((bookId, timelineData, summary) => serviceRef.saveTimeline(bookId, timelineData, summary)));
    ipcMain.handle('novel:create-character', wrap((bookId, payload) => serviceRef.createCharacter(bookId, payload)));
    ipcMain.handle('novel:create-chapter', wrap((bookId, payload) => serviceRef.createChapter(bookId, payload)));
    ipcMain.handle('novel:update-book-meta', wrap((bookId, patch) => serviceRef.updateBookMeta(bookId, patch)));
    ipcMain.handle('novel:set-book-cover', wrap((bookId, payload) => serviceRef.setBookCover(bookId, payload)));
    ipcMain.handle('novel:list-edit-logs', wrap((bookId) => serviceRef.listEditLogs(bookId)));
    ipcMain.handle('novel:mark-edit-logs', wrap((bookId, logIds, synced, note) => serviceRef.markEditLogsStatus(bookId, logIds, synced, note)));

    ipcMain.handle('novel:list-agents', wrap(() => chatServiceRef.listAgents()));
    ipcMain.handle('novel:list-models', wrap(() => chatServiceRef.listModels()));
    ipcMain.handle('novel:agent-chat', async (event, payload) => {
        if (!isAllowedSender(event)) {
            return { success: false, error: '无权从当前页面访问小说书库接口。' };
        }
        const requestId = String(payload?.requestId || `nv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
        const senderKey = `${event.sender.id}:${requestId}`;
        if (activeChats.has(senderKey)) {
            return { success: false, error: '正在生成同一请求，请稍候。' };
        }
        const controller = new AbortController();
        activeChats.set(senderKey, controller);
        event.sender.once?.('destroyed', () => controller.abort());
        try {
            const data = await chatServiceRef.runRevisionChat({ ...payload, requestId }, {
                signal: controller.signal,
                onReasoning: delta => emitChatEvent(event.sender, { requestId, type: 'reasoning', delta }),
                onChunk: delta => emitChatEvent(event.sender, { requestId, type: 'chunk', delta }),
            });
            emitChatEvent(event.sender, { requestId, type: 'done', ...data });
            return { success: true, data };
        } catch (error) {
            const aborted = controller.signal.aborted || error?.name === 'AbortError';
            const message = aborted ? '已中止生成' : (error?.message || String(error));
            emitChatEvent(event.sender, { requestId, type: aborted ? 'aborted' : 'error', error: message });
            return { success: false, aborted, error: message };
        } finally {
            activeChats.delete(senderKey);
        }
    });
    ipcMain.handle('novel:agent-chat-cancel', async (event, requestId) => {
        if (!isAllowedSender(event)) {
            return { success: false, error: '无权从当前页面访问小说书库接口。' };
        }
        const senderKey = `${event.sender.id}:${String(requestId || '')}`;
        const ctrl = activeChats.get(senderKey);
        if (!ctrl) return { success: true, data: { cancelled: false } };
        ctrl.abort();
        return { success: true, data: { cancelled: true } };
    });
}

function dispose() {
    for (const ctrl of activeChats.values()) {
        ctrl.abort();
    }
    activeChats.clear();
    if (!domainIpc) return;
    for (const ch of CHANNELS) {
        domainIpc.removeHandler?.(ch);
    }
    domainIpc = null;
}

module.exports = {
    initialize,
    dispose,
    CHANNELS,
    isAllowedSender,
};
