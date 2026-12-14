'use strict';

// 小说书库插件：3D 立体书架、分书仓库大纲读写、思维导图分支时间线与用户修改记录。
// 主进程：modules/ipc/novelHandlers.js
// 渲染端：Novelmodules/novel.html
const { invoke, on } = require('../core/define');

module.exports = {
    handlers: ['modules/ipc/novelHandlers.js'],
    roles: ['utility', 'chat'],
    api: {
        novelListBooks: invoke('novel:list-books'),
        novelCreateBook: invoke('novel:create-book', 'payload'),
        novelGetWorkspace: invoke('novel:get-workspace', 'bookId'),
        novelReadFile: invoke('novel:read-file', 'bookId', 'relPath'),
        novelSaveFile: invoke('novel:save-file', 'bookId', 'relPath', 'content', 'options'),
        novelSearchBook: invoke('novel:search-book', 'bookId', 'query', 'options'),
        novelSaveTimeline: invoke('novel:save-timeline', 'bookId', 'timelineData', 'summary'),
        novelCreateCharacter: invoke('novel:create-character', 'bookId', 'payload'),
        novelCreateChapter: invoke('novel:create-chapter', 'bookId', 'payload'),
        novelUpdateBookMeta: invoke('novel:update-book-meta', 'bookId', 'patch'),
        novelSetBookCover: invoke('novel:set-book-cover', 'bookId', 'payload'),
        novelListEditLogs: invoke('novel:list-edit-logs', 'bookId'),
        novelMarkEditLogs: invoke('novel:mark-edit-logs', 'bookId', 'logIds', 'synced', 'note'),
        novelListAgents: invoke('novel:list-agents'),
        novelListModels: invoke('novel:list-models'),
        novelAgentChat: invoke('novel:agent-chat', 'payload'),
        novelAgentChatCancel: invoke('novel:agent-chat-cancel', 'requestId'),
        onNovelAgentChatStream: on('novel:agent-chat-stream'),
    },
};
