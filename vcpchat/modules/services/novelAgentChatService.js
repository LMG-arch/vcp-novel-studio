// modules/services/novelAgentChatService.js
// 小说书库划词改稿对话服务：聚合本地 VCPChat Agent 与 VCPToolBox 人设（默认置顶「惊鸿」），
// 基于全局 VCP 服务器连接配置发起轻量流式协同修改对话（禁止越权写盘工具调用）。
'use strict';

const fs = require('fs-extra');
const path = require('path');
const { pathToFileURL } = require('url');
const { vcpChatUrl, normalizeVcpServerUrl } = require('../utils/vcpServerRoutes');

const DEFAULT_VCP_TOOLBOX_DIR = path.resolve(__dirname, '..', '..', '..', 'VCPToolBox');

function stripVcpPlaceholdersForPlainApi(rawText) {
    return String(rawText || '')
        .replace(/\[\[[\s\S]*?\]\]/g, '')
        .replace(/\{\{[^}]+\}\}/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function isLocalVcpServer(serverUrl) {
    const normalized = normalizeVcpServerUrl(serverUrl);
    if (!normalized) return false;
    try {
        const host = new URL(normalized).hostname.toLowerCase();
        return host === 'localhost' || host === '127.0.0.1' || host === '::1';
    } catch {
        return false;
    }
}

async function resolveToolboxAvatarUrl(vcptoolboxDir, agentName, promptFile) {
    const avatarDir = path.join(vcptoolboxDir, 'image', 'AgentAvatar');
    if (!await fs.pathExists(avatarDir)) return null;
    const stem = path.basename(String(promptFile || ''), path.extname(String(promptFile || '')));
    const candidates = [
        `${stem}_01.jpg`,
        `${stem}_01.png`,
        `${stem}.jpg`,
        `${stem}.png`,
        `${agentName}_01.jpg`,
        `${agentName}.jpg`,
        `${agentName}.png`,
    ].filter(Boolean);
    for (const file of candidates) {
        const abs = path.join(avatarDir, file);
        if (await fs.pathExists(abs)) {
            const stat = await fs.stat(abs).catch(() => null);
            const ver = stat ? `?v=${Math.round(stat.mtimeMs)}` : '';
            return `${pathToFileURL(abs).href}${ver}`;
        }
    }
    return null;
}

async function loadToolboxExtraAgents(vcptoolboxDir, existingNamesSet) {
    const mapPath = path.join(vcptoolboxDir, 'agent_map.json');
    const agentDir = path.join(vcptoolboxDir, 'Agent');
    if (!await fs.pathExists(mapPath)) return [];
    let mapObj = {};
    try {
        mapObj = await fs.readJson(mapPath);
    } catch {
        return [];
    }

    const extras = [];
    for (const [name, promptFile] of Object.entries(mapObj || {})) {
        if (!name || existingNamesSet.has(name)) continue;
        const promptPath = path.join(agentDir, String(promptFile || ''));
        if (!await fs.pathExists(promptPath)) continue;
        const rawPrompt = await fs.readFile(promptPath, 'utf8').catch(() => '');
        const avatarUrl = await resolveToolboxAvatarUrl(vcptoolboxDir, name, promptFile);
        extras.push({
            id: `vcptoolbox:${name}`,
            name,
            source: 'vcptoolbox',
            avatarUrl,
            model: 'VCPModelAuto',
            temperature: 0.72,
            maxOutputTokens: 8192,
            systemPrompt: `{{${name}}}`,
            plainPromptFallback: stripVcpPlaceholdersForPlainApi(rawPrompt),
        });
    }
    return extras;
}

async function listAvailableAgents({ getLocalAgents, vcptoolboxDir = DEFAULT_VCP_TOOLBOX_DIR } = {}) {
    let local = [];
    try {
        const res = typeof getLocalAgents === 'function' ? await getLocalAgents() : [];
        if (Array.isArray(res)) local = res;
    } catch {
        local = [];
    }

    const normalizedLocal = local.map(a => {
        const cfg = a.config || a;
        return {
            id: a.id,
            name: a.name || cfg.name || a.id,
            source: 'vcpchat',
            avatarUrl: a.avatarUrl || null,
            model: cfg.model || 'VCPModelAuto',
            temperature: typeof cfg.temperature === 'number' ? cfg.temperature : 0.7,
            maxOutputTokens: typeof cfg.maxOutputTokens === 'number' ? cfg.maxOutputTokens : 8192,
            systemPrompt: cfg.systemPrompt || `你是 ${a.name || cfg.name || a.id}。`,
            plainPromptFallback: '',
        };
    });

    const existingNames = new Set(normalizedLocal.map(a => a.name));
    const extras = await loadToolboxExtraAgents(vcptoolboxDir, existingNames);
    const merged = [...normalizedLocal, ...extras];

    // 小说书库场景按协同专长排优先序：惊鸿 > Nova > 青木 > 其它
    const priority = new Map([['惊鸿', 0], ['Nova', 1], ['青木', 2]]);
    merged.sort((a, b) => {
        const pa = priority.has(a.name) ? priority.get(a.name) : 99;
        const pb = priority.has(b.name) ? priority.get(b.name) : 99;
        if (pa !== pb) return pa - pb;
        return String(a.name).localeCompare(String(b.name), 'zh-CN');
    });
    return merged;
}

function listAvailableModels({ getCachedModels } = {}) {
    const seen = new Set();
    const result = [];
    const add = (id, name) => {
        const key = String(id || '').trim();
        if (!key || seen.has(key)) return;
        seen.add(key);
        result.push({ id: key, name: String(name || key).trim() });
    };

    add('VCPModelAuto', 'VCPModelAuto（智能语义路由）');
    const cached = typeof getCachedModels === 'function' ? getCachedModels() : [];
    if (Array.isArray(cached)) {
        for (const item of cached) {
            if (typeof item === 'string') add(item, item);
            else if (item?.id) add(item.id, item.name || item.id);
        }
    }
    return result;
}

function resolveRequestModel(requestedModel, agent, settings, cachedModels = []) {
    const candidates = [
        requestedModel,
        agent?.model,
        'VCPModelAuto',
        settings?.topicSummaryModel,
        settings?.musicLyricsTranslateModel,
        Array.isArray(cachedModels) && cachedModels[0]?.id,
    ];
    for (const c of candidates) {
        const val = typeof c === 'string' ? c.trim() : '';
        if (val) return val;
    }
    return 'VCPModelAuto';
}

function buildNovelSystemPrompt({ agent, serverUrl, bookMeta, relPath, selectedText, contextBefore, contextAfter, readonly }) {
    const basePrompt = (() => {
        const sp = String(agent?.systemPrompt || '').trim();
        if (!sp) return `你是 ${agent?.name || '写作助手'}。`;
        if (!isLocalVcpServer(serverUrl) && agent?.plainPromptFallback && /^\{\{[^}]+\}\}$/.test(sp)) {
            return agent.plainPromptFallback;
        }
        return sp;
    })();

    const workspacePolicy = [
        '[[VCPToolUse=Forbidden]]',
        '---',
        '【当前工作环境：VCPChat 小说书库 · 划词协同改稿小窗】',
        `- 正在阅读/修订作品：《${bookMeta?.title || '未命名作品'}》（题材：${bookMeta?.genre || '未设定'}）`,
        `- 当前打开文件：${relPath || '未指定'}${readonly ? '（历史只读快照，仅探讨分析，不能写回原文件）' : ''}`,
        '',
        '【当前锁定选区前文参考（截取至多 800 字）】',
        contextBefore ? contextBefore.slice(-800) : '（位于文件开头）',
        '',
        '【<<< 当前选中原文 >>>】',
        selectedText || '（未选中片段）',
        '【<<</ 当前选中原文 >>>】',
        '',
        '【当前锁定选区后文参考（截取至多 800 字）】',
        contextAfter ? contextAfter.slice(0, 800) : '（位于文件末尾）',
        '',
        '【小窗协同输出规范】',
        '1. 文件落盘与修改记录将由小说书库编辑器直接托管保存，本轮严禁输出或伪造 <<<[TOOL_REQUEST]>>> 等工具请求，也不要重复重写整篇文件。',
        '2. 当作者需要你修改、润色、扩写、精简或修正这段文字时：请务必在回复中用 `<revise>` 和 `</revise>` 标签完整包裹**可以直接无缝替换「当前选中原文」的新版本文本**（注意衔接前后文的人称、时态、标点风格），标签外再用 1-3 句简述改动思路；不要在 `<revise>` 内夹带多余标题或解释性批注。',
        '3. 若作者只是问设定问题、找灵感、体检防吃书或让你提选项，则直接清晰作答即可，无需强行附带 `<revise>`。',
    ].join('\n');

    return `${basePrompt}\n\n${workspacePolicy}`;
}

async function consumeSseOrJsonResponse(response, { onChunk, onReasoning }) {
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
        const data = await response.json();
        const msg = data?.choices?.[0]?.message || {};
        const content = Array.isArray(msg.content)
            ? msg.content.map(part => part?.text || '').join('')
            : String(msg.content ?? '');
        const reasoning = String(msg.reasoning_content || msg.reasoning || '');
        if (reasoning) onReasoning?.(reasoning);
        if (content) onChunk?.(content);
        return { content, reasoning };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let content = '';
    let reasoning = '';

    const handleEventLine = rawLine => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        let parsed;
        try {
            parsed = JSON.parse(payload);
        } catch {
            return;
        }
        if (parsed?.error) {
            throw new Error(parsed.error?.message || JSON.stringify(parsed.error));
        }
        const delta = parsed?.choices?.[0]?.delta;
        const fullMsg = parsed?.choices?.[0]?.message;
        const rPart = delta?.reasoning_content ?? delta?.reasoning ?? fullMsg?.reasoning_content ?? '';
        if (rPart) {
            reasoning += String(rPart);
            onReasoning?.(String(rPart));
        }
        const cPart = delta?.content ?? fullMsg?.content ?? '';
        if (cPart) {
            const text = Array.isArray(cPart) ? cPart.map(p => p?.text || '').join('') : String(cPart);
            if (text) {
                content += text;
                onChunk?.(text);
            }
        }
    };

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
            handleEventLine(line);
        }
    }
    if (buffer.trim()) handleEventLine(buffer);
    return { content, reasoning };
}

class NovelAgentChatService {
    constructor({
        readSettings,
        getLocalAgents,
        getCachedModels,
        vcptoolboxDir = DEFAULT_VCP_TOOLBOX_DIR,
        fetchImpl = globalThis.fetch,
    } = {}) {
        this.readSettings = readSettings;
        this.getLocalAgents = getLocalAgents;
        this.getCachedModels = getCachedModels;
        this.vcptoolboxDir = vcptoolboxDir;
        this.fetchImpl = fetchImpl;
    }

    async listAgents() {
        const agents = await listAvailableAgents({
            getLocalAgents: this.getLocalAgents,
            vcptoolboxDir: this.vcptoolboxDir,
        });
        return agents.map(a => ({
            id: a.id,
            name: a.name,
            source: a.source,
            avatarUrl: a.avatarUrl,
            model: a.model,
        }));
    }

    listModels() {
        return listAvailableModels({ getCachedModels: this.getCachedModels });
    }

    async runRevisionChat(payload, { onChunk, onReasoning, signal } = {}) {
        const settings = (await this.readSettings?.()) || {};
        if (!settings.vcpServerUrl) {
            throw new Error('未配置 VCP 服务器地址（请在 VCPChat 设置 → VCP 连接中配置）。');
        }
        const endpoint = vcpChatUrl(settings.vcpServerUrl, false);

        const fullAgents = await listAvailableAgents({
            getLocalAgents: this.getLocalAgents,
            vcptoolboxDir: this.vcptoolboxDir,
        });
        const agent = fullAgents.find(a => a.id === payload?.agentId)
            || fullAgents.find(a => a.name === payload?.agentName)
            || fullAgents[0];

        const cachedModels = typeof this.getCachedModels === 'function' ? this.getCachedModels() : [];
        const model = resolveRequestModel(payload?.model, agent, settings, cachedModels);

        const systemPrompt = buildNovelSystemPrompt({
            agent,
            serverUrl: settings.vcpServerUrl,
            bookMeta: payload?.bookMeta,
            relPath: payload?.relPath,
            selectedText: payload?.selectedText,
            contextBefore: payload?.contextBefore,
            contextAfter: payload?.contextAfter,
            readonly: Boolean(payload?.readonly),
        });

        const history = Array.isArray(payload?.messages)
            ? payload.messages
                .filter(m => m && (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim())
                .slice(-20)
                .map(m => ({ role: m.role, content: String(m.content) }))
            : [];
        if (history.length === 0) {
            throw new Error('请输入要发送给 Agent 的修改指令或问题。');
        }

        const headers = { 'Content-Type': 'application/json' };
        if (settings.vcpApiKey) headers.Authorization = `Bearer ${settings.vcpApiKey}`;

        const response = await this.fetchImpl(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                model,
                stream: true,
                temperature: typeof agent?.temperature === 'number' ? agent.temperature : 0.7,
                max_tokens: typeof agent?.maxOutputTokens === 'number' ? agent.maxOutputTokens : 8192,
                messages: [
                    { role: 'system', content: systemPrompt },
                    ...history,
                ],
                requestId: payload?.requestId,
            }),
            signal,
        });

        if (!response.ok) {
            const errText = await response.text().catch(() => '');
            throw new Error(`VCP 服务返回错误（HTTP ${response.status}）：${errText.slice(0, 240)}`);
        }

        const result = await consumeSseOrJsonResponse(response, { onChunk, onReasoning });
        return {
            content: result.content,
            reasoning: result.reasoning,
            model,
            agentId: agent?.id || '',
            agentName: agent?.name || 'Agent',
        };
    }
}

module.exports = {
    NovelAgentChatService,
    listAvailableAgents,
    listAvailableModels,
    buildNovelSystemPrompt,
    stripVcpPlaceholdersForPlainApi,
};
