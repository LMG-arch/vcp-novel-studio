// Novelmodules/novel.js
// 小说书库插件：3D 三视角书架、仓库大纲编辑、思维导图式分支时间线与修改记录协同。
'use strict';

const api = window.utilityAPI || window.electronAPI;

const STORAGE_KEYS = {
    ambiance: 'vcp_novel_bamboo_ambiance',
    uiThemeMode: 'vcp_novel_ui_theme_mode',
    readerFontSize: 'vcp_novel_reader_font_size',
    shelfViewMode: 'vcp_novel_shelf_view_mode',
    bambooReaderMode: 'vcp_novel_bamboo_reader_mode',
    inlineReadEditMode: 'vcp_novel_inline_read_edit_mode',
    sidebarCollapsed: 'vcp_novel_sidebar_collapsed',
    collapsedGroups: 'vcp_novel_collapsed_groups',
    collapsedVolumes: 'vcp_novel_collapsed_volumes',
};

const FONT_SIZE_MIN = 14;
const FONT_SIZE_MAX = 34;
const FONT_SIZE_DEFAULT = 18;
const FONT_SIZE_STEP = 2;
const ALLOWED_UI_THEMES = ['vcp', 'paper', 'bamboo-night'];

function loadInitialUiThemeMode() {
    try {
        const saved = localStorage.getItem(STORAGE_KEYS.uiThemeMode);
        if (ALLOWED_UI_THEMES.includes(saved)) return saved;
    } catch { /* ignore */ }
    return 'vcp';
}

function clampFontSize(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return FONT_SIZE_DEFAULT;
    return Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, Math.round(n)));
}

function loadInitialReaderFontSize() {
    try {
        const raw = localStorage.getItem(STORAGE_KEYS.readerFontSize);
        if (raw !== null) return clampFontSize(raw);
    } catch { /* ignore */ }
    return FONT_SIZE_DEFAULT;
}

const EDIT_MARKS_ANCHOR = '<!-- 惊鸿修订备注区（导出发布时可按此标记一键整块剥离） -->';
const EDIT_MARKS_ANCHOR_RE = /<!--\s*(?:惊鸿修订备注区|NOVEL_PLUGIN_EDIT_MARKS)[^>]*-->/;

function loadStoredSet(key, fallbackArr = []) {
    try {
        const raw = localStorage.getItem(key);
        if (raw === null) return new Set(fallbackArr);
        const parsed = JSON.parse(raw);
        return new Set(Array.isArray(parsed) ? parsed : fallbackArr);
    } catch {
        return new Set(fallbackArr);
    }
}

function saveStoredSet(key, setObj) {
    try {
        localStorage.setItem(key, JSON.stringify(Array.from(setObj)));
    } catch { /* ignore */ }
}

const state = {
    books: [],
    shelfQuery: '',
    shelfGenre: 'all',
    uiThemeMode: loadInitialUiThemeMode(),
    vcpThemeBrightness: 'dark',
    readerFontSize: loadInitialReaderFontSize(),
    shelfViewMode: localStorage.getItem(STORAGE_KEYS.shelfViewMode) === 'desk' ? 'desk' : 'cabinet',
    bambooReaderMode: localStorage.getItem(STORAGE_KEYS.bambooReaderMode) === '1',
    inlineReadEditMode: localStorage.getItem(STORAGE_KEYS.inlineReadEditMode) === '1',
    activeInlineBlock: null,
    iseContext: null,
    pendingFlashStart: -1,
    nbCoverDataUrl: null,
    emCoverMode: 'keep', // keep | upload | reset
    emCoverDataUrl: null,
    openingBook: false,
    currentBookId: null,
    workspace: null,
    activeSubview: 'files', // files | timeline | editlogs
    activeFilePath: null,
    savedContent: '',
    currentContent: '',
    fileDirty: false,
    fileReadonly: false,
    editorMode: 'preview', // preview | split | edit
    sidebarCollapsed: localStorage.getItem(STORAGE_KEYS.sidebarCollapsed) === '1',
    outlineQuery: '',
    outlineSearchMode: 'outline', // outline | content
    contentSearchLoading: false,
    contentSearchResult: null,
    collapsedGroups: loadStoredSet(STORAGE_KEYS.collapsedGroups, ['world', 'lore', 'notes', 'logs']),
    collapsedVolumes: loadStoredSet(STORAGE_KEYS.collapsedVolumes, []),

    // 时间线状态
    timeline: null,
    tlDirty: false,
    tlSelectedId: null,
    tlUndoStack: [],
    tlBranchFilter: 'all',
    tlCharFilter: 'all',
    tlMajorOnly: false,
    tlScale: 1,
    tlPanX: 48,
    tlPanY: 64,
    tlTargetScale: 1,
    tlTargetPanX: 48,
    tlTargetPanY: 64,
    tlAnimRaf: 0,
    tlInteractTimer: 0,
    tlZoomLabelText: '',
    tlNodePositions: new Map(),
    tlCardMap: new Map(),
    tlEdgeRecords: [],
    tlSvgMaxX: 960,
    tlSvgMaxY: 580,
    tlRenderVersion: 0,
    tlRenderedSig: '',

    // 划词 Agent 协同改稿小窗状态
    pendingSelection: null,
    acAgents: [],
    acModels: [],
    acLoaded: false,
    acAgentId: '',
    acModel: '',
    acDocked: false,
    acStreaming: false,
    acRequestId: null,
    acContext: null,
    acMessages: [],
    acStreamUnsub: null,
};

const $ = id => document.getElementById(id);

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
}

async function call(promise) {
    const res = await promise;
    if (!res?.success) throw new Error(res?.error || '操作失败');
    return res.data;
}

let toastTimer = null;
function toast(message, type = 'info') {
    const el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.className = `toast ${type}`;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, type === 'error' ? 4800 : 2600);
}

function sanitizeHtmlFragment(html) {
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
    doc.querySelectorAll('script, style, iframe, object, embed').forEach(el => el.remove());
    doc.querySelectorAll('*').forEach(el => {
        for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            if (name.startsWith('on') || (name === 'href' && /^\s*javascript:/i.test(attr.value))) {
                el.removeAttribute(attr.name);
            }
        }
    });
    return doc.body.firstElementChild ? doc.body.firstElementChild.innerHTML : '';
}

function renderMarkdownSafe(md) {
    const html = window.marked ? window.marked.parse(String(md || '')) : `<pre>${escapeHtml(md)}</pre>`;
    return sanitizeHtmlFragment(html);
}

const GUOFENG_PALETTES = {
    xianxia: { spine: '#2d4a44', coverFrom: '#385b54', coverTo: '#1c312d', accent: '#d3bd8e', text: '#f5efe2' },
    scifi: { spine: '#24364a', coverFrom: '#2f4760', coverTo: '#172534', accent: '#b7c9d8', text: '#f0f4f8' },
    history: { spine: '#4b2b29', coverFrom: '#603835', coverTo: '#2d1917', accent: '#d9c29c', text: '#f8f1e6' },
    mystery: { spine: '#43384d', coverFrom: '#544661', coverTo: '#261f2c', accent: '#d3c2cf', text: '#f5f0f6' },
    ink: { spine: '#cfc8b8', coverFrom: '#e5dfd1', coverTo: '#b8b09f', accent: '#365850', text: '#241e18' },
};

function applyTheme(theme) {
    const mode = theme === 'light' ? 'light' : 'dark';
    state.vcpThemeBrightness = mode;
    document.body.classList.toggle('light-theme', mode === 'light');
    document.body.setAttribute('data-vcp-theme', mode);
    syncAmbianceButton();
}

function applyNovelUiThemeMode(themeMode, { persist = true } = {}) {
    const next = ALLOWED_UI_THEMES.includes(themeMode) ? themeMode : 'vcp';
    state.uiThemeMode = next;
    document.body.classList.toggle('novel-theme-paper', next === 'paper');
    document.body.classList.toggle('novel-theme-bamboo-night', next === 'bamboo-night');
    if (persist) {
        try {
            localStorage.setItem(STORAGE_KEYS.uiThemeMode, next);
        } catch { /* ignore */ }
    }
    syncAmbianceButton();
}

function syncAmbianceButton() {
    const btn = $('shelf-ambiance-btn');
    if (!btn) return;
    if (state.uiThemeMode === 'paper') {
        btn.textContent = '暖纸护眼';
        btn.title = '当前为低蓝光暖纸护眼模式（点击切换为：竹轩幽夜）';
    } else if (state.uiThemeMode === 'bamboo-night') {
        btn.textContent = '竹轩幽夜';
        btn.title = '当前为竹轩幽夜暗色（点击恢复跟随 VCPChat 主题）';
    } else {
        const tone = state.vcpThemeBrightness === 'light' ? '浅色' : '深色';
        btn.textContent = `VCP主题 · ${tone}`;
        btn.title = '当前已同步 VCPChat 实时主题（点击切换为：暖纸护眼）';
    }
}

function initAmbiance() {
    applyNovelUiThemeMode(state.uiThemeMode, { persist: false });
}

function reloadVcpThemeStylesheet(revision) {
    const link = $('vcp-theme-stylesheet') || document.querySelector('link[href*="../styles/themes.css"]');
    if (!link) return;
    try {
        const url = new URL(link.href, window.location.href);
        url.searchParams.set('themeVersion', String(revision || Date.now()));
        link.href = url.href;
    } catch {
        link.href = `../styles/themes.css?themeVersion=${encodeURIComponent(String(revision || Date.now()))}`;
    }
}

function applyReaderFontSize(nextSize, { persist = true } = {}) {
    const fs = clampFontSize(nextSize);
    const editorFs = Math.max(13, fs - 2);
    state.readerFontSize = fs;
    document.body.style.setProperty('--nv-reader-font-size', `${fs}px`);
    document.body.style.setProperty('--nv-editor-font-size', `${editorFs}px`);
    const labelBtn = $('font-size-label');
    if (labelBtn) labelBtn.textContent = `${fs}px`;
    const decBtn = $('font-size-dec-btn');
    const incBtn = $('font-size-inc-btn');
    if (decBtn) decBtn.disabled = fs <= FONT_SIZE_MIN;
    if (incBtn) incBtn.disabled = fs >= FONT_SIZE_MAX;
    if (persist) {
        try {
            localStorage.setItem(STORAGE_KEYS.readerFontSize, String(fs));
        } catch { /* ignore */ }
    }
}

function stepReaderFontSize(delta, { announce = false } = {}) {
    const prev = state.readerFontSize;
    const next = clampFontSize(prev + delta);
    applyReaderFontSize(next);
    if (announce && next !== prev) {
        toast(`字体已调至 ${next}px`);
    }
}

function stripMarkdownFormatting(md) {
    return String(md || '')
        .replace(/```[\s\S]*?```/g, m => m.replace(/```[^\n]*\n?|```/g, ''))
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
        .replace(/[*_~`]+/g, '');
}

function computeDocumentWordStats(content, relPath = '') {
    const raw = String(content || '');
    const isJson = /\.json$/i.test(String(relPath || ''));
    const { bodyMd, marksMd } = isJson ? { bodyMd: raw, marksMd: '' } : splitDocumentBodyAndMarks(raw);
    const bodyChars = bodyMd.replace(/\s+/g, '').length;
    const plainChars = isJson ? bodyChars : stripMarkdownFormatting(bodyMd).replace(/\s+/g, '').length;
    const totalChars = raw.replace(/\s+/g, '').length;
    const bodyLines = bodyMd ? bodyMd.split(/\r?\n/).length : 0;
    const hasMarks = Boolean(marksMd.trim());
    const readMinutes = Math.max(1, Math.ceil(plainChars / 450));
    return { isJson, bodyChars, plainChars, totalChars, bodyLines, hasMarks, readMinutes };
}

function updateDocumentWordCountUI() {
    const badge = $('doc-word-count-badge');
    if (!badge) return;
    if (!state.activeFilePath) {
        badge.hidden = true;
        badge.textContent = '';
        badge.title = '';
        return;
    }
    const fmt = n => Number(n || 0).toLocaleString('zh-CN');
    const cur = computeDocumentWordStats(state.currentContent, state.activeFilePath);
    const saved = computeDocumentWordStats(state.savedContent, state.activeFilePath);
    const delta = state.fileDirty ? cur.bodyChars - saved.bodyChars : 0;

    badge.hidden = false;
    badge.textContent = '';
    const mainLabel = document.createTextNode(
        cur.isJson ? `JSON · ${fmt(cur.bodyChars)} 字符` : `正文 ${fmt(cur.bodyChars)} 字`,
    );
    badge.appendChild(mainLabel);

    if (delta !== 0) {
        const deltaSpan = document.createElement('span');
        deltaSpan.className = `word-count-delta${delta < 0 ? ' negative' : ''}`;
        deltaSpan.textContent = `(${delta > 0 ? `+${fmt(delta)}` : fmt(delta)})`;
        badge.appendChild(deltaSpan);
    }

    const lines = [
        `当前文档：${state.activeFilePath}`,
        cur.isJson
            ? `有效字符数（不含空白）：${fmt(cur.bodyChars)} 字符`
            : `正文字数（不含空白与文末备注）：${fmt(cur.bodyChars)} 字`,
    ];
    if (!cur.isJson) {
        lines.push(`纯文本字数（去除 Markdown 标记参考）：${fmt(cur.plainChars)} 字`);
        if (cur.hasMarks) lines.push(`含文末备注总字符：${fmt(cur.totalChars)} 字符`);
    }
    lines.push(`总行数：${fmt(cur.bodyLines)} 行 · 预计阅读约 ${cur.readMinutes} 分钟`);
    if (delta !== 0) {
        lines.push(`较已保存版本变化：${delta > 0 ? `+${fmt(delta)}` : fmt(delta)} 字`);
    }
    badge.title = lines.join('\n');
}

function openModal(id) {
    const el = $(id);
    if (!el) return;
    el.hidden = false;
    const firstInput = el.querySelector('input, select, textarea, button:not([data-close-modal])');
    firstInput?.focus();
}

function closeAllModals() {
    document.querySelectorAll('.modal-backdrop').forEach(m => { m.hidden = true; });
}

// ==================== 视图一：惊鸿竹轩 3D 藏书阁 ====================

function formatCompactWords(count) {
    const n = Number(count) || 0;
    if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')}万字`;
    return `${n}字`;
}
function calcBookThickness(wordCount) {
    const w = Number(wordCount) || 0;
    const thick = Math.max(24, Math.min(34, 24 + Math.round(Math.log10(w + 10) * 1.8)));
    return { thick, half: Math.round(thick / 2) };
}

function calcBookHeight(book, idx) {
    const seed = String(book.title || '').length * 5 + (Number(book.chapterCount) || 0) + idx * 3;
    const offsets = [0, 8, -4, 12, 4];
    return 202 + offsets[seed % offsets.length];
}

function resolveBookPalette(book) {
    if (book.coverTheme && GUOFENG_PALETTES[book.coverTheme]) {
        return GUOFENG_PALETTES[book.coverTheme];
    }
    return book.palette || GUOFENG_PALETTES.xianxia;
}

function createTableOrnament(rowIdx) {
    const wrap = document.createElement('div');
    wrap.className = 'shelf-ornament';
    wrap.setAttribute('aria-hidden', 'true');
    if (rowIdx % 2 === 0) {
        // 还原惊鸿竹轩原画桌案静物：青瓷花瓶白梅 + 天青釉茶盏 + 两卷平放蓝青线装书
        wrap.innerHTML = `
            <svg viewBox="0 0 112 84" fill="none">
                <!-- 平放古籍两函 -->
                <rect x="8" y="64" width="54" height="10" rx="1.5" fill="#2c4454" stroke="#b9c6cc" stroke-width="0.8"/>
                <rect x="11" y="66" width="16" height="5" rx="0.5" fill="#f1ead8"/>
                <rect x="6" y="73" width="58" height="9" rx="1.5" fill="#3b5a52" stroke="#d3bd8e" stroke-width="0.8"/>
                <line x1="20" y1="64" x2="20" y2="82" stroke="#e8dfc8" stroke-width="1" stroke-dasharray="2 2"/>
                <!-- 天青釉小茶壶与茶盏 -->
                <ellipse cx="48" cy="59" rx="8" ry="5" fill="#89aba0" stroke="#c8dcd4" stroke-width="0.8"/>
                <path d="M55 57 Q60 55 58 60" stroke="#89aba0" stroke-width="1.5" fill="none"/>
                <rect x="44" y="52" width="8" height="2.5" rx="1" fill="#9fc0b5"/>
                <ellipse cx="32" cy="61" rx="5.5" ry="3.2" fill="#99bbb0" stroke="#d5e5df" stroke-width="0.7"/>
                <!-- 青瓷花瓶与素白花枝 -->
                <path d="M84 44 C78 52 75 68 80 80 H94 C99 68 96 52 90 44 L91 29 H83 Z" fill="#7c9f95" stroke="#c9ded7" stroke-width="0.9"/>
                <path d="M87 29 Q79 14 71 8 M87 29 Q94 12 103 7 M87 22 Q91 15 95 16" stroke="#5c493b" stroke-width="1.2" stroke-linecap="round"/>
                <circle cx="71" cy="8" r="2.8" fill="#faf6ee"/><circle cx="77" cy="14" r="2.3" fill="#f4efe2"/>
                <circle cx="102" cy="8" r="2.6" fill="#faf6ee"/><circle cx="95" cy="15" r="2.2" fill="#f6f1e4"/>
                <circle cx="84" cy="12" r="2.4" fill="#faf6ee"/>
            </svg>`;
    } else {
        wrap.innerHTML = `
            <svg viewBox="0 0 112 84" fill="none">
                <!-- 平放三函线装旧卷与铜镇尺、青瓷香炉 -->
                <rect x="38" y="64" width="60" height="9" rx="1.5" fill="#43384d" stroke="#d3c2cf" stroke-width="0.8"/>
                <rect x="34" y="73" width="66" height="9" rx="1.5" fill="#2d4a44" stroke="#d3bd8e" stroke-width="0.8"/>
                <rect x="44" y="59" width="46" height="4" rx="1" fill="#8b6b43"/>
                <path d="M12 66 C12 58 28 58 28 66 L26 80 H14 Z" fill="#6f9086" stroke="#c3d7d0" stroke-width="0.8"/>
                <ellipse cx="20" cy="60" rx="6" ry="2.2" fill="#95b7ac"/>
                <path d="M20 55 Q17 45 21 38 Q24 31 19 23" stroke="rgba(225,235,230,0.45)" stroke-width="1.2" stroke-linecap="round"/>
            </svg>`;
    }
    return wrap;
}

function applyShelfViewModeUI() {
    const cabinet = document.querySelector('.guofeng-cabinet');
    const isDesk = state.shelfViewMode === 'desk';
    if (cabinet) cabinet.classList.toggle('mode-bamboo-desk', isDesk);
    const titleEl = $('cabinet-plaque-title');
    if (titleEl) titleEl.textContent = isDesk ? '青轩竹简书案' : '竹轩藏书阁';
    document.querySelectorAll('#shelf-mode-switch [data-shelf-mode]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.shelfMode === state.shelfViewMode);
    });
}

function renderCoverPreviewThumb(thumbEl, resetBtn, imageSrc, themeKey) {
    if (!thumbEl) return;
    if (imageSrc) {
        thumbEl.style.backgroundImage = `url("${imageSrc}")`;
        thumbEl.style.backgroundColor = '';
        thumbEl.textContent = '';
        if (resetBtn) resetBtn.hidden = false;
    } else {
        const pal = GUOFENG_PALETTES[themeKey] || GUOFENG_PALETTES.xianxia;
        thumbEl.style.backgroundImage = `linear-gradient(155deg, ${pal.coverFrom}, ${pal.coverTo})`;
        thumbEl.style.color = pal.text || '#f5efe2';
        thumbEl.textContent = '默认古风';
        if (resetBtn) resetBtn.hidden = true;
    }
}

function readCoverImageFile(file) {
    return new Promise((resolve, reject) => {
        if (!file) return reject(new Error('未选择图片文件'));
        if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type)) {
            return reject(new Error('仅支持 PNG、JPG 或 WEBP 图片作为封面'));
        }
        if (file.size > 8 * 1024 * 1024) {
            return reject(new Error('封面图片不能超过 8MB'));
        }
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取封面文件失败'));
        reader.readAsDataURL(file);
    });
}

function tokenizeBambooGlyphs(text) {
    const tokens = [];
    const str = String(text || '').replace(/\s+/g, '');
    const re = /\d+(?:\.\d+)?|[a-zA-Z]{1,3}|./gu;
    let m;
    while ((m = re.exec(str)) !== null) {
        const part = m[0];
        const isCombine = part.length > 1 || /^[0-9a-zA-Z]+$/.test(part);
        tokens.push({ raw: part, isCombine });
    }
    return tokens;
}

function formatBambooTokenHtml(token) {
    const safe = escapeHtml(token.raw);
    return token.isCombine ? `<span class="slip-num">${safe}</span>` : safe;
}

function formatBambooInlineText(text, maxGlyphs = 8) {
    const tokens = tokenizeBambooGlyphs(text).slice(0, maxGlyphs);
    return tokens.map(formatBambooTokenHtml).join('');
}

function sliceBambooSummaryCols(text, glyphsPerSlip = 8, maxSlips = 3) {
    const tokens = tokenizeBambooGlyphs(text);
    if (!tokens.length) return [];
    const maxTotal = glyphsPerSlip * maxSlips;
    const truncated = tokens.length > maxTotal;
    const clipped = truncated ? [...tokens.slice(0, maxTotal - 1), { raw: '…', isCombine: false }] : tokens;
    const cols = [];
    for (let i = 0; i < clipped.length; i += glyphsPerSlip) {
        cols.push(clipped.slice(i, i + glyphsPerSlip).map(formatBambooTokenHtml).join(''));
    }
    return cols;
}

function buildBambooSlipHtml({ head, html, cls = '', nodeY = '48%' }) {
    return `
        <div class="bamboo-slip-col ${cls}" style="--node-y:${nodeY}">
            ${head ? `<span class="slip-col-head">${escapeHtml(head)}</span>` : ''}
            <div class="slip-ink-col">${html}</div>
        </div>
    `;
}

function renderBambooDesk(grid, filtered) {
    grid.className = 'bamboo-desk-grid';
    const perMat = Math.max(2, Math.floor(((grid.clientWidth || 900) - 64) / 172));
    const tilts = [-2.0, 1.3, -0.9, 1.8, -1.5, 0.8];
    const offsets = [0, 5, -3, 6, 2, -2];
    const bambooTones = ['slip-amber', 'slip-jade', 'slip-aged'];
    const nodeOffsets = ['44%', '52%', '47%', '55%', '43%', '50%'];
    const matLabels = ['案头左席', '晴窗中席', '砚边清席', '竹影后席'];

    for (let rowIdx = 0, i = 0; i < filtered.length; i += perMat, rowIdx++) {
        const chunk = filtered.slice(i, i + perMat);
        const mat = document.createElement('div');
        mat.className = 'desk-mat-row';

        chunk.forEach((book, idx) => {
            const pal = resolveBookPalette(book);
            const toneCls = bambooTones[(i + idx) % bambooTones.length];
            const item = document.createElement('div');
            item.className = `bamboo-scroll-item ${toneCls}`;
            item.tabIndex = 0;
            item.setAttribute('role', 'button');
            item.setAttribute('aria-label', `展卷打开小说《${book.title}》`);
            item.style.setProperty('--book-from', pal.coverFrom || '#385b54');
            item.style.setProperty('--book-to', pal.coverTo || '#1c312d');
            item.style.setProperty('--book-accent', pal.accent || '#d3bd8e');
            item.style.setProperty('--slip-tilt', `${tilts[(i + idx) % tilts.length]}deg`);
            item.style.setProperty('--slip-offset-y', `${offsets[(i + idx) % offsets.length]}px`);

            const medallionHtml = book.coverImageUrl
                ? `<div class="bamboo-cover-medallion" style="background-image:url('${escapeHtml(book.coverImageUrl)}')" title="自定义封面画签"></div>`
                : '';

            // 严格“一简一列、右起左行”竹简列项排版：绝不横排成书页
            const summaryText = (book.summary || '').trim() || '暂未题写简介，点击展卷入库可补全档案。';
            const summaryCols = sliceBambooSummaryCols(summaryText, 9, 4);
            const authorLabel = `${(book.author || '自著').trim()}·${(book.status || '连载').trim()}`;
            const scaleLabel = `${Number(book.chapterCount) || 0}章·${formatCompactWords(book.wordCount)}`;

            const slips = [];
            slips.push({
                head: '著',
                html: formatBambooInlineText(authorLabel, 9),
                cls: 'slip-meta',
            });
            // 古简多列简介按右起左行流向放入：最右端 summaryCols[0] 挂「旨」标，往左顺接续简
            for (let s = summaryCols.length - 1; s >= 0; s--) {
                slips.push({
                    head: s === 0 ? '旨' : '续',
                    html: summaryCols[s],
                    cls: 'slip-summary',
                });
            }
            // 最右两片静止时始终微露在竹轴右缘：卷帙规模列 + 朱砂启卷列
            slips.push({
                head: '帙',
                html: formatBambooInlineText(scaleLabel, 9),
                cls: 'slip-stats',
            });
            slips.push({
                head: '启',
                html: '展卷入库',
                cls: 'slip-action',
            });

            const openTailWidth = slips.length * 26 + Math.max(0, slips.length - 1) * 3 + 10;
            item.style.setProperty('--tail-open-w', `${openTailWidth}px`);

            const slipsHtml = slips
                .map((slip, sIdx) => buildBambooSlipHtml({
                    ...slip,
                    nodeY: nodeOffsets[(idx + sIdx) % nodeOffsets.length],
                }))
                .join('');

            item.innerHTML = `
                <div class="bamboo-roll-bundle">
                    ${medallionHtml}
                    <div class="bamboo-cord top"><span class="bamboo-cord-knot"></span></div>
                    <div class="bamboo-slip-tag">${escapeHtml(book.title)}</div>
                    <span class="bamboo-genre-seal">${escapeHtml(book.genre || '典籍')}</span>
                    <div class="bamboo-cord bottom"><span class="bamboo-cord-knot"></span></div>
                </div>
                <div class="bamboo-scroll-tail">
                    <div class="bamboo-slips-track">
                        ${slipsHtml}
                    </div>
                </div>
            `;

            const handleOpen = () => openBookWithFlip(book, item);
            item.addEventListener('click', handleOpen);
            item.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpen();
                }
            });
            mat.appendChild(item);
        });

        const label = document.createElement('span');
        label.className = 'desk-mat-label';
        label.textContent = matLabels[rowIdx] || `书案第${rowIdx + 1}席`;
        mat.appendChild(label);
        grid.appendChild(mat);
    }
}

function renderBookshelf() {
    const grid = $('bookshelf-grid');
    const empty = $('shelf-empty');
    const q = state.shelfQuery.trim().toLowerCase();
    applyShelfViewModeUI();

    const filtered = state.books.filter(b => {
        if (state.shelfGenre !== 'all' && !String(b.genre || '').includes(state.shelfGenre)) return false;
        if (!q) return true;
        return [b.title, b.genre, b.author, b.summary].some(s => String(s || '').toLowerCase().includes(q));
    });

    grid.innerHTML = '';
    if (filtered.length === 0) {
        empty.hidden = false;
        return;
    }
    empty.hidden = true;

    if (state.shelfViewMode === 'desk') {
        renderBambooDesk(grid, filtered);
        return;
    }

    grid.className = 'bookshelf-grid';
    const perRow = Math.max(3, Math.floor(((grid.clientWidth || 920) - 130) / 96));
    const tierNums = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
    for (let rowIdx = 0, i = 0; i < filtered.length; i += perRow, rowIdx++) {
        const chunk = filtered.slice(i, i + perRow);
        const row = document.createElement('div');
        row.className = 'shelf-row';

        const booksWrap = document.createElement('div');
        booksWrap.className = 'shelf-books';

        chunk.forEach((book, idx) => {
            const pal = resolveBookPalette(book);
            const { thick, half } = calcBookThickness(book.wordCount);
            const bookHeight = calcBookHeight(book, i + idx);
            const slot = document.createElement('div');
            slot.className = 'book-slot';

            const scene = document.createElement('div');
            scene.className = 'book-3d-scene';
            scene.tabIndex = 0;
            scene.setAttribute('role', 'button');
            scene.setAttribute('aria-label', `打开小说《${book.title}》`);
            scene.style.setProperty('--book-from', pal.coverFrom || '#385b54');
            scene.style.setProperty('--book-to', pal.coverTo || '#1c312d');
            scene.style.setProperty('--book-spine', pal.spine || '#2d4a44');
            scene.style.setProperty('--book-accent', pal.accent || '#d3bd8e');
            scene.style.setProperty('--book-text', pal.text || '#f5efe2');
            scene.style.setProperty('--book-thick', `${thick}px`);
            scene.style.setProperty('--book-half', `${half}px`);
            scene.style.setProperty('--book-h', `${bookHeight}px`);

            const hasCover = Boolean(book.coverImageUrl);
            const coverBgStyle = hasCover ? ` style="background-image:url('${escapeHtml(book.coverImageUrl)}')"` : '';

            scene.innerHTML = `
                <div class="book-3d">
                    <div class="book-cover-back"></div>
                    <div class="book-pages-top"></div>
                    <div class="book-pages-bottom"></div>
                    <div class="book-pages-right"></div>
                    <div class="book-spine-left">
                        <span class="spine-stitch"></span>
                        <div class="spine-slip">
                            <span class="spine-title">${escapeHtml(book.title)}</span>
                        </div>
                        <span class="spine-meta">${escapeHtml(book.genre || '典籍')}</span>
                    </div>
                    <div class="book-cover-front${hasCover ? ' has-custom-cover' : ''}"${coverBgStyle}>
                        <div class="book-cover-frame"></div>
                        <div class="cover-slip">${escapeHtml(book.title)}</div>
                        <span class="book-genre-seal">${escapeHtml(book.genre)}</span>
                        <div class="book-cover-footer">
                            <span>${escapeHtml(book.author || '作者')}</span>
                            <span>${book.chapterCount} 章 · ${book.wordCount} 字</span>
                        </div>
                    </div>
                </div>
            `;

            const handleOpen = () => openBookWithFlip(book, scene);
            scene.addEventListener('click', handleOpen);
            scene.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpen();
                }
            });

            const plaque = document.createElement('div');
            plaque.className = 'book-plaque';
            plaque.innerHTML = `
                <div class="book-plaque-title" title="${escapeHtml(book.title)}">《${escapeHtml(book.title)}》</div>
                <div class="book-plaque-meta">${book.chapterCount}章 · ${formatCompactWords(book.wordCount)}</div>
            `;

            slot.append(scene, plaque);
            booksWrap.appendChild(slot);
        });

        booksWrap.appendChild(createTableOrnament(rowIdx));

        const plankWrap = document.createElement('div');
        plankWrap.className = 'shelf-plank-wrap';
        const tierLabel = tierNums[rowIdx] ? `第${tierNums[rowIdx]}阁` : `第${rowIdx + 1}阁`;
        plankWrap.innerHTML = `
            <div class="shelf-bracket-left"></div>
            <div class="shelf-bracket-right"></div>
            <div class="shelf-plank-top"></div>
            <div class="shelf-plank"><span class="shelf-tier-tag">${tierLabel}</span></div>
        `;
        row.append(booksWrap, plankWrap);
        grid.appendChild(row);
    }
}

async function loadBooks() {
    state.books = await call(api.novelListBooks());
    if (!state.currentBookId) renderBookshelf();
}

async function openBookWithFlip(book, sourceEl = null) {
    if (state.openingBook) return;
    state.openingBook = true;
    const overlay = $('book-open-overlay');
    const coverEl = overlay.querySelector('.opening-book-cover');
    const pagesEl = overlay.querySelector('.opening-book-pages');
    const pal = resolveBookPalette(book);

    const vw = Math.max(320, window.innerWidth || 1280);
    const vh = Math.max(320, window.innerHeight || 800);
    const rect = sourceEl?.getBoundingClientRect?.();
    const dx = rect ? Math.round((rect.left + rect.width / 2) - vw / 2) : 0;
    const dy = rect ? Math.round((rect.top + rect.height / 2) - vh / 2) : 0;
    const sx = rect ? Math.max(0.06, Math.min(0.42, +(rect.width / vw).toFixed(3))) : 0.14;
    const sy = rect ? Math.max(0.10, Math.min(0.45, +(rect.height / vh).toFixed(3))) : 0.25;
    const coverSx = rect ? Math.max(0.28, Math.min(1.1, +(rect.width / 240).toFixed(3))) : 0.5;
    const coverSy = rect ? Math.max(0.28, Math.min(1.1, +(rect.height / 320).toFixed(3))) : 0.6;

    overlay.style.setProperty('--open-from', pal.coverFrom || '#2d4a44');
    overlay.style.setProperty('--open-to', pal.coverTo || '#1c312d');
    overlay.classList.toggle('from-scroll', state.shelfViewMode === 'desk');
    if (coverEl) coverEl.style.backgroundImage = '';

    $('opening-book-title').textContent = `《${book.title}》`;
    $('opening-book-genre').textContent = `${book.genre || '典籍'} · ${book.chapterCount} 章`;
    if ($('opening-pages-bookmeta')) {
        $('opening-pages-bookmeta').textContent = `《${book.title}》`;
    }
    if ($('opening-pages-caption')) {
        $('opening-pages-caption').textContent = state.shelfViewMode === 'desk' ? '展简铺席' : '翻卷入库…';
    }

    // 1. 单序列一体 GPU 全屏展页与掀封动画（飞出 -> 占满全屏 -> 原地无缝融出，绝不接力第二段导致卡顿）
    overlay.hidden = false;
    let pageAnim = null;
    let coverAnim = null;

    if (pagesEl && typeof pagesEl.animate === 'function') {
        pageAnim = pagesEl.animate([
            {
                transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
                borderRadius: '14px',
                opacity: 0.96,
            },
            {
                transform: 'translate(0px, 0px) scale(1, 1)',
                borderRadius: '0px',
                opacity: 1,
                offset: 0.56,
            },
            {
                transform: 'translate(0px, 0px) scale(1, 1)',
                borderRadius: '0px',
                opacity: 1,
                offset: 0.66,
            },
            {
                transform: 'translate(0px, 0px) scale(1, 1)',
                borderRadius: '0px',
                opacity: 0,
            },
        ], {
            duration: 390,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'forwards',
        });
    }
    if (coverEl && typeof coverEl.animate === 'function') {
        coverAnim = coverEl.animate([
            {
                transform: `translate(${dx}px, ${dy}px) scale(${coverSx}, ${coverSy}) rotateY(0deg)`,
                opacity: 1,
            },
            {
                transform: `translate(${Math.round(dx * 0.16)}px, ${Math.round(dy * 0.16)}px) scale(1.12, 1.12) rotateY(-126deg)`,
                opacity: 0.85,
                offset: 0.62,
            },
            {
                transform: 'translate(0px, 0px) scale(1.42, 1.42) rotateY(-164deg)',
                opacity: 0,
            },
        ], {
            duration: 240,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'forwards',
        });
    }

    // 0ms 即时并发拉取书库数据，在书页铺满遮挡（~195ms）期间悄悄切完底层工作区 DOM
    const tStart = performance.now();
    const perf = { start: 0 };
    const wsPromise = call(api.novelGetWorkspace(book.id)).then(r => { perf.wsMs = Math.round(performance.now() - tStart); return r; });
    const readmePromise = call(api.novelReadFile(book.id, 'README_看板.md')).catch(() => null).then(r => { perf.readmeMs = Math.round(performance.now() - tStart); return r; });
    const prepareTimer = new Promise(resolve => setTimeout(resolve, 195));

    try {
        const prepareWorkspaceTask = Promise.all([wsPromise, readmePromise, prepareTimer]).then(
            async ([ws, readmeFile]) => {
                perf.enterStartMs = Math.round(performance.now() - tStart);
                await enterBookWorkspace(book.id, {
                    preloadedWorkspace: ws,
                    preloadedFile: readmeFile,
                });
                perf.enterEndMs = Math.round(performance.now() - tStart);
            }
        );
        await Promise.all([
            prepareWorkspaceTask,
            pageAnim ? pageAnim.finished.then(() => { perf.pageEndMs = Math.round(performance.now() - tStart); }) : Promise.resolve(),
        ]);
        perf.fadeEndMs = Math.round(performance.now() - tStart);
        window.__lastNovelOpenPerf = perf;
    } catch (err) {
        toast(`打开典籍失败：${err.message}`, 'error');
    } finally {
        try { pageAnim?.cancel(); } catch {}
        try { coverAnim?.cancel(); } catch {}
        overlay.classList.remove('from-scroll');
        overlay.hidden = true;
        state.openingBook = false;
    }
}

// ==================== 视图二：书本仓库工作区 ====================

function applySidebarCollapsed() {
    const subview = $('subview-files');
    const expandBtn = $('expand-sidebar-btn');
    const toggleBtn = $('toggle-sidebar-btn');
    if (subview) subview.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
    if (expandBtn) expandBtn.hidden = !state.sidebarCollapsed;
    if (toggleBtn) toggleBtn.title = state.sidebarCollapsed ? '展开左侧目录' : '收起左侧目录';
}

function setSidebarCollapsed(collapsed) {
    state.sidebarCollapsed = Boolean(collapsed);
    try {
        localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, state.sidebarCollapsed ? '1' : '0');
    } catch { /* ignore */ }
    applySidebarCollapsed();
}

function showBookshelfView() {
    if ((state.fileDirty || state.tlDirty) && !window.confirm('当前还有未保存的修改，确定返回书架吗？')) {
        return;
    }
    if (state.acStreaming && state.acRequestId) {
        api.novelAgentChatCancel?.(state.acRequestId).catch(() => {});
    }
    hideSelectionActionBar();
    $('agent-chat-popover').hidden = true;
    stopTimelineAnim();
    state.currentBookId = null;
    state.workspace = null;
    state.fileDirty = false;
    state.tlDirty = false;
    state.tlSelectedId = null;
    state.tlUndoStack = [];
    state.tlRenderedSig = '';
    state.tlCardMap = new Map();
    state.tlEdgeRecords = [];
    setTimelineViewImmediate(1, 48, 64);
    if ($('tl-drawer')) $('tl-drawer').hidden = true;
    state.outlineQuery = '';
    state.outlineSearchMode = 'outline';
    state.contentSearchResult = null;
    if ($('outline-search')) $('outline-search').value = '';
    syncSearchModeUI();
    $('view-workspace').hidden = true;
    $('view-bookshelf').hidden = false;
    document.body.classList.remove('in-workspace');
    $('back-shelf-btn').hidden = true;
    $('workspace-nav').hidden = true;
    state.activeFilePath = null;
    updateDocumentWordCountUI();
    $('header-title').textContent = '藏书阁 · 小说书库';
    $('header-subtitle').textContent = 'D:\\小说 · 卷帙浩繁，藏于青阁';
    loadBooks();
}

async function enterBookWorkspace(bookId, {
    keepTab = false,
    keepFile = false,
    preloadedWorkspace = null,
    preloadedFile = null,
} = {}) {
    const ws = preloadedWorkspace || await call(api.novelGetWorkspace(bookId));
    state.currentBookId = bookId;
    state.workspace = ws;
    if (!keepTab || !state.timeline) {
        stopTimelineAnim();
        state.timeline = structuredClone(ws.timeline);
        state.tlDirty = false;
        state.tlSelectedId = null;
        state.tlUndoStack = [];
        state.tlRenderedSig = '';
        state.tlRenderVersion = (state.tlRenderVersion || 0) + 1;
        setTimelineViewImmediate(1, 48, 64);
        if ($('tl-drawer')) $('tl-drawer').hidden = true;
    }

    $('view-bookshelf').hidden = true;
    $('view-workspace').hidden = false;
    document.body.classList.add('in-workspace');
    $('back-shelf-btn').hidden = false;
    $('workspace-nav').hidden = false;
    $('header-title').textContent = `《${ws.book.title}》`;
    $('header-subtitle').textContent = `${ws.book.genre} · ${ws.book.chapterCount} 章 · ${ws.book.wordCount} 字`;
    $('ws-book-title').textContent = `《${ws.book.title}》`;
    $('ws-book-meta').textContent = `${ws.book.status || '连载创作中'} · ${ws.book.characterCount} 角色 · ${ws.book.timelineNodeCount} 节点`;

    refreshVolumeDatalist(ws);
    applySidebarCollapsed();
    updatePendingBadge(ws.editLogs);
    if (!keepTab) switchSubview('files');
    else if (state.activeSubview === 'editlogs') renderEditLogs();

    const targetPath = (!keepFile || !state.activeFilePath) ? 'README_看板.md' : state.activeFilePath;
    const canUsePreloaded = preloadedFile && preloadedFile.relPath === targetPath;
    await openWorkspaceFile(targetPath, {
        skipDirtyPrompt: true,
        preloadedData: canUsePreloaded ? preloadedFile : null,
        revealInTree: false,
    });
}

function refreshVolumeDatalist(ws) {
    const dl = $('nch-volume-list');
    if (!dl) return;
    const volumes = ws?.outline?.volumes || [];
    dl.innerHTML = volumes.map(v => `<option value="${escapeHtml(v)}"></option>`).join('');
}

function updatePendingBadge(logs) {
    const pending = (logs || []).filter(l => l.status === 'pending').length;
    const badge = $('pending-log-badge');
    badge.textContent = String(pending);
    badge.hidden = pending === 0;
}

function switchSubview(subview) {
    state.activeSubview = subview;
    document.querySelectorAll('#workspace-nav .nav-pill').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.subview === subview);
    });
    $('subview-files').hidden = subview !== 'files';
    $('subview-timeline').hidden = subview !== 'timeline';
    $('subview-editlogs').hidden = subview !== 'editlogs';

    if (subview === 'timeline') {
        const expectedSig = getTimelineRenderSignature();
        if (state.tlRenderedSig !== expectedSig) {
            renderTimelineView();
        } else {
            applyTimelineTransform();
        }
    } else if (subview === 'editlogs') {
        renderEditLogs();
    }
}

function buildOutlineGroups(ws) {
    return [
        { id: 'overview', title: '概览与看板', items: ws.outline.rootFiles.filter(f => f.group === 'overview') },
        { id: 'world', title: '世界观与总纲', items: ws.outline.rootFiles.filter(f => f.group === 'world') },
        {
            id: 'characters',
            title: '人物与得失档案',
            items: [
                ...ws.outline.rootFiles.filter(f => f.group === 'characters'),
                ...ws.outline.characters.map(c => ({ relPath: c.relPath, label: `角色：${c.title}`, exists: true })),
            ],
        },
        { id: 'lore', title: '器物、伏笔与情报', items: ws.outline.rootFiles.filter(f => f.group === 'lore') },
        {
            id: 'notes',
            title: '考据、废案与摘要',
            items: [
                ...ws.outline.rootFiles.filter(f => f.group === 'notes'),
                ...ws.outline.references.map(r => ({ relPath: r.relPath, label: `考据：${r.title}`, exists: true })),
            ],
        },
        {
            id: 'chapters',
            title: '正文章节',
            isChapterGroup: true,
            items: ws.outline.chapters.map(c => ({
                relPath: c.relPath,
                label: c.title,
                volume: c.volume || '',
                exists: true,
            })),
        },
        {
            id: 'logs',
            title: '修改记录与历史快照',
            items: [
                ...ws.outline.rootFiles.filter(f => f.group === 'logs'),
                ...ws.outline.snapshots.map(s => ({ relPath: s.relPath, label: `快照：${s.title}`, exists: true })),
            ],
        },
    ];
}

function getVolumeKey(volume) {
    return volume ? `vol:${volume}` : 'vol:__unassigned__';
}

function ensureOutlineItemVisible(relPath) {
    const ws = state.workspace;
    if (!ws || !relPath) return;
    const groups = buildOutlineGroups(ws);
    for (const grp of groups) {
        const hit = grp.items.find(item => item.relPath === relPath);
        if (!hit) continue;
        if (state.collapsedGroups.delete(grp.id)) {
            saveStoredSet(STORAGE_KEYS.collapsedGroups, state.collapsedGroups);
        }
        if (grp.isChapterGroup && hit.volume) {
            if (state.collapsedVolumes.delete(getVolumeKey(hit.volume))) {
                saveStoredSet(STORAGE_KEYS.collapsedVolumes, state.collapsedVolumes);
            }
        }
        break;
    }
}

function syncSearchModeUI() {
    const modeBtn = $('outline-search-mode');
    const input = $('outline-search');
    const clearBtn = $('outline-search-clear');
    const foldOps = document.querySelector('.outline-fold-ops');
    if (modeBtn) {
        modeBtn.dataset.searchMode = state.outlineSearchMode;
        modeBtn.textContent = state.outlineSearchMode === 'content' ? '全文中' : '全文';
        modeBtn.title = state.outlineSearchMode === 'content'
            ? '当前：全书正文关键词检索（点击切回目录过滤）'
            : '切换为全书正文关键词检索';
    }
    if (input) {
        input.placeholder = state.outlineSearchMode === 'content'
            ? '输入正文、人物、物品或伏笔关键词...'
            : '搜索目录、分卷或章节...';
    }
    if (clearBtn) clearBtn.hidden = !state.outlineQuery;
    if (foldOps) foldOps.hidden = state.outlineSearchMode === 'content' && state.outlineQuery.trim().length > 0;
}

function createOutlineItemButton(item, qLower = '') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `outline-item${state.activeFilePath === item.relPath ? ' active' : ''}${item.exists ? '' : ' missing'}`;
    btn.dataset.relPath = item.relPath;
    const labelHtml = qLower ? highlightQueryHtml(item.label, qLower) : escapeHtml(item.label);
    btn.innerHTML = `<span class="outline-item-name" title="${escapeHtml(item.relPath)}">${labelHtml}</span>`;
    btn.addEventListener('click', () => {
        if (item.relPath === '03_时间线数据.json') {
            switchSubview('timeline');
            return;
        }
        openWorkspaceFile(item.relPath);
    });
    return btn;
}

function highlightQueryHtml(text, qLower) {
    const raw = String(text || '');
    if (!qLower) return escapeHtml(raw);
    const idx = raw.toLowerCase().indexOf(qLower);
    if (idx === -1) return escapeHtml(raw);
    const before = raw.slice(0, idx);
    const hit = raw.slice(idx, idx + qLower.length);
    const after = raw.slice(idx + qLower.length);
    return `${escapeHtml(before)}<mark class="search-hit">${escapeHtml(hit)}</mark>${escapeHtml(after)}`;
}

let contentSearchTimer = null;
function scheduleContentSearch(immediate = false) {
    clearTimeout(contentSearchTimer);
    const q = state.outlineQuery.trim();
    if (!q) {
        state.contentSearchResult = null;
        state.contentSearchLoading = false;
        renderOutlineTree();
        return;
    }
    if (state.outlineSearchMode !== 'content') return;
    state.contentSearchLoading = true;
    renderOutlineTree();
    const run = async () => {
        if (!state.currentBookId || state.outlineSearchMode !== 'content') return;
        const targetQuery = state.outlineQuery.trim();
        if (!targetQuery) return;
        try {
            const res = await call(api.novelSearchBook(state.currentBookId, targetQuery, { includeSnapshots: false, limit: 60 }));
            if (state.outlineQuery.trim() === targetQuery && state.outlineSearchMode === 'content') {
                state.contentSearchResult = res;
                state.contentSearchLoading = false;
                renderOutlineTree();
            }
        } catch (err) {
            state.contentSearchLoading = false;
            state.contentSearchResult = { query: targetQuery, totalFilesMatched: 0, results: [], error: err.message };
            renderOutlineTree();
        }
    };
    contentSearchTimer = setTimeout(run, immediate ? 0 : 240);
}

function scrollToMatchInEditor(query, lineNo) {
    if (!query && !lineNo) return;
    const ta = $('markdown-source');
    const preview = $('markdown-preview');
    const text = state.currentContent || '';

    if (ta && state.editorMode !== 'preview') {
        const lines = text.split('\n');
        let lineStart = 0;
        const targetLineIdx = Math.max(0, Math.min(lines.length - 1, (Number(lineNo) || 1) - 1));
        for (let i = 0; i < targetLineIdx; i++) lineStart += lines[i].length + 1;
        const lineStr = lines[targetLineIdx] || '';
        const qIdx = query ? lineStr.toLowerCase().indexOf(query.toLowerCase()) : 0;
        const selStart = qIdx >= 0 ? lineStart + qIdx : lineStart;
        const selEnd = query && qIdx >= 0 ? selStart + query.length : lineStart + lineStr.length;
        ta.focus();
        ta.setSelectionRange(selStart, selEnd);
        const lineRatio = targetLineIdx / Math.max(1, lines.length);
        ta.scrollTop = Math.max(0, ta.scrollHeight * lineRatio - ta.clientHeight * 0.35);
    }

    if (preview && state.editorMode !== 'edit' && query) {
        const qLower = query.toLowerCase();
        const blocks = preview.querySelectorAll('p, li, h1, h2, h3, h4, td, blockquote, pre');
        for (const el of blocks) {
            if ((el.textContent || '').toLowerCase().includes(qLower)) {
                el.scrollIntoView({ block: 'center', behavior: 'smooth' });
                break;
            }
        }
    }
}

function renderContentSearchResults(container, hintEl) {
    const q = state.outlineQuery.trim();
    const qLower = q.toLowerCase();
    if (hintEl) {
        hintEl.textContent = state.contentSearchLoading
            ? '正在检索全书正文与设定...'
            : `全文检索：命中 ${state.contentSearchResult?.totalFilesMatched || 0} 个文件`;
    }
    if (state.contentSearchLoading) {
        container.innerHTML = '<div class="outline-empty-tip">正在翻检全书内容，请稍候...</div>';
        return;
    }
    const res = state.contentSearchResult;
    if (!res || res.results.length === 0) {
        container.innerHTML = `
            <div class="outline-empty-tip">
                未在全书内容中搜到「${escapeHtml(q)}」${res?.error ? `<br>${escapeHtml(res.error)}` : ''}
                <br><button class="outline-inline-link" type="button" data-switch-outline-search="1">切回仅按目录标题过滤</button>
            </div>`;
        container.querySelector('[data-switch-outline-search]')?.addEventListener('click', () => {
            state.outlineSearchMode = 'outline';
            syncSearchModeUI();
            renderOutlineTree();
        });
        return;
    }

    container.innerHTML = '';
    for (const file of res.results) {
        const card = document.createElement('div');
        card.className = 'search-result-card';
        const headBtn = document.createElement('button');
        headBtn.type = 'button';
        headBtn.className = 'search-result-head';
        headBtn.innerHTML = `
            <span class="outline-item-name">${highlightQueryHtml(file.label, qLower)}</span>
            <span class="outline-count">${file.matchCount > 0 ? `${file.matchCount}处` : '标题'}</span>`;
        headBtn.addEventListener('click', async () => {
            await openWorkspaceFile(file.relPath);
            scrollToMatchInEditor(q, file.matches[0]?.lineNo || 1);
        });
        card.appendChild(headBtn);

        const pathEl = document.createElement('div');
        pathEl.className = 'search-result-path';
        pathEl.textContent = file.volume ? `${file.volume} · ${file.relPath}` : file.relPath;
        card.appendChild(pathEl);

        for (const m of file.matches) {
            const snipBtn = document.createElement('button');
            snipBtn.type = 'button';
            snipBtn.className = 'search-snippet';
            snipBtn.innerHTML = `<span class="muted">L${m.lineNo}</span> ${highlightQueryHtml(m.snippet, qLower)}`;
            snipBtn.addEventListener('click', async () => {
                await openWorkspaceFile(file.relPath);
                scrollToMatchInEditor(q, m.lineNo);
            });
            card.appendChild(snipBtn);
        }
        container.appendChild(card);
    }
}

function renderOutlineTree() {
    const container = $('repo-outline-tree');
    const hintEl = $('outline-volume-hint');
    const ws = state.workspace;
    if (!ws || !container) return;

    syncSearchModeUI();
    const q = state.outlineQuery.trim();
    const qLower = q.toLowerCase();
    if (state.outlineSearchMode === 'content' && q) {
        renderContentSearchResults(container, hintEl);
        return;
    }

    const volumes = ws.outline.volumes || [];
    if (hintEl) {
        hintEl.textContent = volumes.length > 0
            ? `已建 ${volumes.length} 卷 · 共 ${ws.outline.chapters.length} 章`
            : `共 ${ws.outline.chapters.length} 章（新建章节可填分卷）`;
    }

    const groups = buildOutlineGroups(ws);
    container.innerHTML = '';
    let renderedCount = 0;

    for (const grp of groups) {
        const matched = grp.items.filter(item =>
            !qLower
            || String(item.label).toLowerCase().includes(qLower)
            || String(item.relPath).toLowerCase().includes(qLower)
            || String(item.volume || '').toLowerCase().includes(qLower)
        );
        if (matched.length === 0) continue;
        renderedCount += matched.length;

        const isCollapsed = !qLower && state.collapsedGroups.has(grp.id);
        const groupEl = document.createElement('div');
        groupEl.className = `outline-group${isCollapsed ? ' collapsed' : ''}`;
        groupEl.dataset.groupId = grp.id;

        const headerBtn = document.createElement('button');
        headerBtn.type = 'button';
        headerBtn.className = 'outline-group-header';
        headerBtn.setAttribute('aria-expanded', String(!isCollapsed));
        headerBtn.innerHTML = `
            <span class="outline-group-left">
                <span class="outline-caret" aria-hidden="true">▾</span>
                <span>${escapeHtml(grp.title)}</span>
            </span>
            <span class="outline-count">${matched.length}</span>
        `;
        headerBtn.addEventListener('click', () => {
            if (qLower) {
                groupEl.classList.toggle('collapsed');
                return;
            }
            if (state.collapsedGroups.has(grp.id)) state.collapsedGroups.delete(grp.id);
            else state.collapsedGroups.add(grp.id);
            saveStoredSet(STORAGE_KEYS.collapsedGroups, state.collapsedGroups);
            const nextCollapsed = state.collapsedGroups.has(grp.id);
            groupEl.classList.toggle('collapsed', nextCollapsed);
            headerBtn.setAttribute('aria-expanded', String(!nextCollapsed));
        });

        const bodyEl = document.createElement('div');
        bodyEl.className = 'outline-group-body';

        if (grp.isChapterGroup && (volumes.length > 0 || matched.some(m => m.volume))) {
            const byVol = new Map();
            for (const v of volumes) byVol.set(v, []);
            for (const item of matched) {
                const key = item.volume || '';
                if (!byVol.has(key)) byVol.set(key, []);
                byVol.get(key).push(item);
            }
            for (const [volName, volItems] of byVol.entries()) {
                if (volItems.length === 0) continue;
                const volKey = getVolumeKey(volName);
                const volCollapsed = !qLower && state.collapsedVolumes.has(volKey);
                const volWrap = document.createElement('div');
                volWrap.className = `outline-volume${volCollapsed ? ' collapsed' : ''}`;

                const volHead = document.createElement('button');
                volHead.type = 'button';
                volHead.className = 'outline-volume-header';
                volHead.setAttribute('aria-expanded', String(!volCollapsed));
                volHead.innerHTML = `
                    <span class="outline-group-left">
                        <span class="outline-caret" aria-hidden="true">▾</span>
                        <span class="outline-volume-name">${escapeHtml(volName || '未分卷章节')}</span>
                    </span>
                    <span class="outline-count">${volItems.length}</span>
                `;
                volHead.addEventListener('click', () => {
                    if (qLower) {
                        volWrap.classList.toggle('collapsed');
                        return;
                    }
                    if (state.collapsedVolumes.has(volKey)) state.collapsedVolumes.delete(volKey);
                    else state.collapsedVolumes.add(volKey);
                    saveStoredSet(STORAGE_KEYS.collapsedVolumes, state.collapsedVolumes);
                    const nextVolCollapsed = state.collapsedVolumes.has(volKey);
                    volWrap.classList.toggle('collapsed', nextVolCollapsed);
                    volHead.setAttribute('aria-expanded', String(!nextVolCollapsed));
                });

                const volBody = document.createElement('div');
                volBody.className = 'outline-volume-body';
                for (const item of volItems) {
                    volBody.appendChild(createOutlineItemButton(item, qLower));
                }
                volWrap.append(volHead, volBody);
                bodyEl.appendChild(volWrap);
            }
        } else {
            for (const item of matched) {
                bodyEl.appendChild(createOutlineItemButton(item, qLower));
            }
        }

        groupEl.append(headerBtn, bodyEl);
        container.appendChild(groupEl);
    }

    if (renderedCount === 0 && q) {
        container.innerHTML = `
            <div class="outline-empty-tip">
                目录中未找到包含「${escapeHtml(q)}」的条目
                <br><button class="outline-inline-link" type="button" data-try-content-search="1">改为在全书正文中搜索</button>
            </div>`;
        container.querySelector('[data-try-content-search]')?.addEventListener('click', () => {
            state.outlineSearchMode = 'content';
            syncSearchModeUI();
            scheduleContentSearch(true);
        });
    }
}

function collapseAllOutline() {
    const ws = state.workspace;
    if (!ws) return;
    buildOutlineGroups(ws).forEach(g => state.collapsedGroups.add(g.id));
    (ws.outline.volumes || []).forEach(v => state.collapsedVolumes.add(getVolumeKey(v)));
    if ((ws.outline.chapters || []).some(c => !c.volume)) state.collapsedVolumes.add(getVolumeKey(''));
    saveStoredSet(STORAGE_KEYS.collapsedGroups, state.collapsedGroups);
    saveStoredSet(STORAGE_KEYS.collapsedVolumes, state.collapsedVolumes);
    renderOutlineTree();
}

function expandAllOutline() {
    state.collapsedGroups.clear();
    state.collapsedVolumes.clear();
    saveStoredSet(STORAGE_KEYS.collapsedGroups, state.collapsedGroups);
    saveStoredSet(STORAGE_KEYS.collapsedVolumes, state.collapsedVolumes);
    renderOutlineTree();
}

async function openWorkspaceFile(relPath, {
    skipDirtyPrompt = false,
    preloadedData = null,
    revealInTree = true,
} = {}) {
    if (!skipDirtyPrompt && state.fileDirty && !window.confirm('当前文件尚未保存，切换将丢失未保存内容，确定切换？')) {
        return;
    }
    try {
        const data = preloadedData || await call(api.novelReadFile(state.currentBookId, relPath));
        const normalizedContent = String(data.content || '').replace(/\r\n/g, '\n');
        closeInlineBlockEditor({ discard: true });
        hideInlineSelectionEditor();
        state.activeFilePath = data.relPath;
        state.savedContent = normalizedContent;
        state.currentContent = normalizedContent;
        state.fileDirty = false;
        state.fileReadonly = Boolean(data.readonly);

        $('current-file-path').textContent = data.relPath;
        $('markdown-source').value = normalizedContent;
        $('markdown-source').readOnly = state.fileReadonly;
        $('file-readonly-badge').hidden = !state.fileReadonly;
        $('file-dirty-badge').hidden = true;
        $('save-file-btn').disabled = true;
        $('edit-remark-input').value = '';

        const hint = $('file-context-hint');
        if (data.relPath.startsWith('角色档案/')) {
            hint.textContent = '角色档案提示：双击或开启「阅读直改」即可直接在阅读页改写条目，也可切「双栏」对照修改。';
            hint.hidden = false;
        } else if (data.relPath === '11_用户修改记录.md') {
            hint.textContent = '同步提示：也可以直接切换到顶部「修改记录」视图查看改动段落对照并复制摘要给惊鸿。';
            hint.hidden = false;
        } else {
            hint.hidden = true;
        }

        if (revealInTree) ensureOutlineItemVisible(data.relPath);
        updateDocumentWordCountUI();
        renderEditorPreview();
        if (!(state.outlineSearchMode === 'content' && state.outlineQuery.trim())) {
            renderOutlineTree();
        }
        hideSelectionActionBar();
    } catch (error) {
        toast(`读取失败：${error.message}`, 'error');
    }
}

function applyBambooReaderMode() {
    const preview = $('markdown-preview');
    const btn = $('toggle-bamboo-reader-btn');
    if (preview) preview.classList.toggle('bamboo-vertical-reader', Boolean(state.bambooReaderMode));
    if (btn) btn.classList.toggle('active', Boolean(state.bambooReaderMode));
}

function applyInlineReadEditMode() {
    const preview = $('markdown-preview');
    const btn = $('toggle-inline-edit-btn');
    const canInline = Boolean(
        state.inlineReadEditMode
        && !state.fileReadonly
        && state.activeFilePath
        && !/\.json$/i.test(state.activeFilePath)
        && state.activeFilePath !== '11_用户修改记录.md'
    );
    if (preview) preview.classList.toggle('inline-edit-ready', canInline);
    if (btn) btn.classList.toggle('active', Boolean(state.inlineReadEditMode));
}

function setEditorMode(mode) {
    closeInlineBlockEditor({ discard: true });
    state.editorMode = mode;
    const body = $('editor-body');
    body.className = `editor-body mode-${mode}`;
    document.querySelectorAll('.mode-btn[data-editor-mode]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.editorMode === mode);
    });
    applyBambooReaderMode();
    applyInlineReadEditMode();
    if (mode !== 'edit') renderEditorPreview();
}

function updateCurrentContentDraft(nextContent, { flashStart = -1, autoRemark = '' } = {}) {
    state.currentContent = String(nextContent || '');
    state.fileDirty = state.currentContent !== state.savedContent;
    $('markdown-source').value = state.currentContent;
    $('file-dirty-badge').hidden = !state.fileDirty;
    $('save-file-btn').disabled = !state.fileDirty || state.fileReadonly;
    if (autoRemark && !$('edit-remark-input').value.trim()) {
        $('edit-remark-input').value = autoRemark;
    }
    state.pendingFlashStart = flashStart;
    updateDocumentWordCountUI();
    renderEditorPreview();
}

function renderEditMarksFooterHtml(marksRaw) {
    const lines = String(marksRaw || '').split(/\r?\n/);
    const entries = [];
    for (const rawLine of lines) {
        const line = rawLine.trim();
        const m = line.match(/^-\s*\[([^\]]+)\]\s*修改位置：([^|]+)\|\s*改动前：([^|]+)\|\s*改动后：([^|]+)\|\s*原因：(.+)$/);
        if (m) {
            entries.push({
                time: m[1].trim(),
                loc: m[2].trim(),
                before: m[3].trim(),
                after: m[4].trim(),
                reason: m[5].trim(),
            });
        }
    }
    if (!entries.length) {
        return `<div class="preview-edit-marks-footer">${renderMarkdownSafe(marksRaw)}</div>`;
    }
    const itemsHtml = entries.map(e => `
        <div class="preview-mark-entry">
            <div class="preview-mark-meta">[${escapeHtml(e.time)}] <strong>${escapeHtml(e.loc)}</strong> · 原因：${escapeHtml(e.reason)}</div>
            <div class="preview-mark-diff">
                <div class="preview-mark-before">- 改动前：${escapeHtml(e.before)}</div>
                <div class="preview-mark-after">+ 改动后：${escapeHtml(e.after)}</div>
            </div>
        </div>
    `).join('');
    return `
        <div class="preview-edit-marks-footer">
            <div class="preview-marks-title">📜 文末修改备注存档（共 ${entries.length} 条）</div>
            ${itemsHtml}
        </div>
    `;
}

function splitDocumentBodyAndMarks(content) {
    const src = String(content || '');
    const m = src.match(EDIT_MARKS_ANCHOR_RE);
    const markerIdx = m ? m.index : src.indexOf(EDIT_MARKS_ANCHOR);
    if (markerIdx === -1) {
        return { bodyEnd: src.length, marksStart: src.length, bodyMd: src, marksMd: '' };
    }
    let bodyEnd = markerIdx;
    const prefix = src.slice(0, markerIdx);
    const sepMatch = prefix.match(/\n+---\s*\n*$/);
    if (sepMatch) bodyEnd = markerIdx - sepMatch[0].length;
    return {
        bodyEnd,
        marksStart: markerIdx,
        bodyMd: src.slice(0, bodyEnd),
        marksMd: src.slice(markerIdx),
    };
}

function wrapBlockTokenHtml(rawHtml, start, end, extraTag = 'div') {
    const tpl = document.createElement('template');
    tpl.innerHTML = sanitizeHtmlFragment(rawHtml).trim();
    const children = Array.from(tpl.content.children);
    if (children.length === 1) {
        const node = children[0];
        node.classList.add('editable-md-block');
        node.setAttribute('data-md-start', String(start));
        node.setAttribute('data-md-end', String(end));
        return node.outerHTML;
    }
    const wrap = document.createElement(extraTag);
    wrap.className = 'editable-md-block';
    wrap.setAttribute('data-md-start', String(start));
    wrap.setAttribute('data-md-end', String(end));
    wrap.innerHTML = tpl.innerHTML;
    return wrap.outerHTML;
}

function renderInteractiveMarkdownBody(bodyMd) {
    const tokens = window.marked.lexer(bodyMd);
    const chunks = [];
    let cursor = 0;

    for (const token of tokens) {
        const pos = bodyMd.indexOf(token.raw, cursor);
        const start = pos >= 0 ? pos : cursor;
        const end = pos >= 0 ? pos + token.raw.length : cursor;
        if (pos >= 0) cursor = end;

        if (token.type === 'space') continue;

        if (token.type === 'list' && Array.isArray(token.items) && token.items.length > 0) {
            const listTag = token.ordered ? 'ol' : 'ul';
            const listStart = token.ordered && token.start && token.start !== 1 ? ` start="${Number(token.start)}"` : '';
            let itemCursor = start;
            const itemHtmls = [];
            for (const item of token.items) {
                const iPos = bodyMd.indexOf(item.raw, itemCursor);
                const iStart = iPos >= 0 ? iPos : itemCursor;
                const iEnd = iPos >= 0 ? iPos + item.raw.length : itemCursor;
                if (iPos >= 0) itemCursor = iEnd;
                const inner = window.marked.parser(item.tokens || []);
                const cleanInner = sanitizeHtmlFragment(inner);
                itemHtmls.push(`<li class="editable-md-block" data-md-start="${iStart}" data-md-end="${iEnd}">${cleanInner}</li>`);
            }
            chunks.push(`<${listTag}${listStart}>${itemHtmls.join('')}</${listTag}>`);
            continue;
        }

        const rendered = window.marked.parser([token]);
        if (token.type === 'hr' || token.type === 'html') {
            chunks.push(sanitizeHtmlFragment(rendered));
            continue;
        }
        chunks.push(wrapBlockTokenHtml(rendered, start, end));
    }

    return chunks.join('\n');
}

function hidePreviewBlockEditChip() {
    const chip = $('preview-block-edit-chip');
    if (chip) {
        chip.hidden = true;
        chip.dataset.targetStart = '';
        chip.dataset.targetEnd = '';
    }
}

function closeInlineBlockEditor({ commit = false, discard = false } = {}) {
    const active = state.activeInlineBlock;
    if (!active) return false;
    const { wrap, blockEl, textarea, start, end, origRaw, hadTrailingNewline } = active;
    const rawTrimmed = textarea ? textarea.value : origRaw;
    const origNoTrail = origRaw.replace(/\n+$/, '');
    const changed = rawTrimmed !== origNoTrail;

    state.activeInlineBlock = null;
    if (!commit || discard || !changed) {
        if (wrap?.parentNode) wrap.remove();
        if (blockEl) blockEl.hidden = false;
        return false;
    }

    const updatedText = rawTrimmed.trim() === ''
        ? ''
        : (hadTrailingNewline && !rawTrimmed.endsWith('\n') ? `${rawTrimmed}\n` : rawTrimmed);
    let nextFull = `${state.currentContent.slice(0, start)}${updatedText}${state.currentContent.slice(end)}`;
    if (updatedText === '') {
        nextFull = nextFull.replace(/\n{3,}/g, '\n\n');
    }
    updateCurrentContentDraft(nextFull, { flashStart: start });
    return true;
}

function openInlineBlockEditor(blockEl) {
    const previewEl = $('markdown-preview');
    if (!blockEl || !previewEl || state.fileReadonly || /\.json$/i.test(state.activeFilePath || '')) return;
    if (state.activeFilePath === '11_用户修改记录.md') {
        return toast('修改记录同步队列请切换双栏或「修改记录」标签管理');
    }

    if (state.activeInlineBlock) {
        const oldBlocks = Array.from(previewEl.querySelectorAll('.editable-md-block'));
        const targetIdx = oldBlocks.indexOf(blockEl);
        const committed = closeInlineBlockEditor({ commit: true });
        if (committed && targetIdx >= 0) {
            const newBlocks = Array.from(previewEl.querySelectorAll('.editable-md-block'));
            const delta = newBlocks.length - oldBlocks.length;
            const mappedIdx = Math.max(0, Math.min(newBlocks.length - 1, targetIdx + delta));
            if (newBlocks[mappedIdx]) blockEl = newBlocks[mappedIdx];
        }
    }

    const start = Number(blockEl.dataset.mdStart);
    const end = Number(blockEl.dataset.mdEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;

    hideSelectionActionBar();
    hidePreviewBlockEditChip();

    const origRaw = state.currentContent.slice(start, end);
    const hadTrailingNewline = origRaw.endsWith('\n');
    const initialVal = origRaw.replace(/\n+$/, '');

    const wrap = document.createElement('div');
    wrap.className = 'inline-block-editor-wrap';

    const textarea = document.createElement('textarea');
    textarea.className = 'inline-block-textarea';
    textarea.spellcheck = false;
    textarea.value = initialVal;

    const toolbar = document.createElement('div');
    toolbar.className = 'inline-block-toolbar';
    toolbar.innerHTML = `
        <span class="inline-block-hint">Ctrl+Enter 应用 · Ctrl+S 保存 · Esc 取消</span>
        <div class="inline-block-actions">
            <button class="btn secondary mini" type="button" data-ib-act="cancel">取消</button>
            <button class="btn secondary mini" type="button" data-ib-act="apply">✓ 应用</button>
            <button class="btn primary mini" type="button" data-ib-act="save">💾 应用并保存</button>
        </div>
    `;

    wrap.append(textarea, toolbar);
    blockEl.hidden = true;
    blockEl.insertAdjacentElement('afterend', wrap);

    const resizeTa = () => {
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.max(54, Math.min(280, textarea.scrollHeight + 4))}px`;
    };
    resizeTa();
    textarea.addEventListener('input', resizeTa);

    state.activeInlineBlock = {
        wrap,
        blockEl,
        textarea,
        start,
        end,
        origRaw,
        hadTrailingNewline,
    };

    toolbar.querySelector('[data-ib-act="cancel"]').addEventListener('click', () => {
        closeInlineBlockEditor({ discard: true });
    });
    toolbar.querySelector('[data-ib-act="apply"]').addEventListener('click', () => {
        closeInlineBlockEditor({ commit: true });
    });
    toolbar.querySelector('[data-ib-act="save"]').addEventListener('click', async () => {
        closeInlineBlockEditor({ commit: true });
        if (state.fileDirty) await saveCurrentFile();
    });

    textarea.addEventListener('keydown', async e => {
        if (e.key === 'Escape') {
            e.preventDefault();
            closeInlineBlockEditor({ discard: true });
        } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            closeInlineBlockEditor({ commit: true });
        } else if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
            e.preventDefault();
            closeInlineBlockEditor({ commit: true });
            if (state.fileDirty) await saveCurrentFile();
        }
    });

    textarea.focus();
    const len = textarea.value.length;
    textarea.setSelectionRange(len, len);
}

function appendNewParagraphFromPreview() {
    if (state.fileReadonly || !state.activeFilePath) return;
    closeInlineBlockEditor({ commit: true });
    const { bodyEnd, bodyMd } = splitDocumentBodyAndMarks(state.currentContent);
    const trimmedBody = bodyMd.trimEnd();
    const sep = trimmedBody ? '\n\n' : '';
    const insertStart = trimmedBody.length + sep.length;
    const placeholder = '（在此续写新段落…）';
    const tail = state.currentContent.slice(bodyEnd);
    const nextFull = `${trimmedBody}${sep}${placeholder}${tail}`;
    updateCurrentContentDraft(nextFull, { flashStart: insertStart });

    requestAnimationFrame(() => {
        const blocks = Array.from($('markdown-preview').querySelectorAll('.editable-md-block'));
        const target = blocks.find(b => Number(b.dataset.mdStart) === insertStart) || blocks[blocks.length - 1];
        if (target) {
            openInlineBlockEditor(target);
            if (state.activeInlineBlock?.textarea) {
                state.activeInlineBlock.textarea.select();
            }
        }
    });
}

function renderEditorPreview() {
    const preview = $('markdown-preview');
    const prevScrollTop = preview.scrollTop;
    const prevScrollLeft = preview.scrollLeft;
    state.activeInlineBlock = null;
    hidePreviewBlockEditChip();
    applyBambooReaderMode();
    applyInlineReadEditMode();

    if (state.activeFilePath && /\.json$/i.test(state.activeFilePath)) {
        preview.innerHTML = `<pre>${escapeHtml(state.currentContent)}</pre>`;
        return;
    }

    const editable = !state.fileReadonly
        && state.activeFilePath !== '11_用户修改记录.md'
        && Boolean(window.marked?.lexer && window.marked?.parser);

    if (!editable) {
        preview.innerHTML = renderMarkdownSafe(state.currentContent);
        preview.scrollTop = prevScrollTop;
        preview.scrollLeft = prevScrollLeft;
        return;
    }

    const { bodyMd, marksMd } = splitDocumentBodyAndMarks(state.currentContent);
    const bodyHtml = renderInteractiveMarkdownBody(bodyMd);
    const appendHtml = `
        <div class="preview-append-bar">
            <button id="preview-append-para-btn" class="preview-append-btn" type="button">+ 在阅读页末尾续写一段</button>
        </div>
    `;
    const marksHtml = marksMd ? renderEditMarksFooterHtml(marksMd) : '';
    preview.innerHTML = `${bodyHtml}${appendHtml}${marksHtml}`;

    $('preview-append-para-btn')?.addEventListener('click', appendNewParagraphFromPreview);

    preview.scrollTop = prevScrollTop;
    preview.scrollLeft = prevScrollLeft;

    if (state.pendingFlashStart >= 0) {
        const targetStart = state.pendingFlashStart;
        state.pendingFlashStart = -1;
        const flashEl = Array.from(preview.querySelectorAll('.editable-md-block'))
            .find(el => Number(el.dataset.mdStart) === targetStart);
        if (flashEl) {
            flashEl.classList.add('just-edited-flash');
            flashEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            setTimeout(() => flashEl.classList.remove('just-edited-flash'), 1200);
        }
    }
}

async function saveCurrentFile() {
    if (!state.currentBookId || !state.activeFilePath || state.fileReadonly) return;
    if (state.activeInlineBlock) closeInlineBlockEditor({ commit: true });
    const summary = $('edit-remark-input').value.trim();
    const createSnapshot = $('create-snapshot-cb').checked;
    try {
        const res = await call(api.novelSaveFile(state.currentBookId, state.activeFilePath, state.currentContent, {
            summary: summary || undefined,
            createSnapshot,
        }));
        const normSaved = String(res.content || '').replace(/\r\n/g, '\n');
        state.savedContent = normSaved;
        state.currentContent = normSaved;
        state.fileDirty = false;
        $('markdown-source').value = normSaved;
        $('file-dirty-badge').hidden = true;
        $('save-file-btn').disabled = true;
        $('edit-remark-input').value = '';
        updateDocumentWordCountUI();
        renderEditorPreview();
        const chCount = Array.isArray(res.changes) ? res.changes.length : 0;
        if (res.snapshotPath) {
            toast(`已保存，生成快照 ${res.snapshotPath}${chCount ? ` 并记录 ${chCount} 处段落改动` : ''}`);
        } else if (chCount > 0) {
            toast(`已保存，已将 ${chCount} 处改动前/后段落写入备注与修改记录`);
        } else {
            toast('已保存，并写入文末备注与修改记录');
        }
        await enterBookWorkspace(state.currentBookId, { keepTab: true, keepFile: true });
    } catch (error) {
        toast(`保存失败：${error.message}`, 'error');
    }
}

// ==================== 子视图 B：思维导图分支时间线 ====================

function computeTimelineLayout(timeline) {
    const branches = timeline?.branches || [];
    const nodes = timeline?.nodes || [];
    const branchLane = new Map();
    branches.forEach((b, idx) => branchLane.set(b.id, idx));

    const nodeById = new Map(nodes.map(n => [n.id, n]));
    const depthCache = new Map();
    const visiting = new Set();

    function getDepth(node) {
        if (!node) return 0;
        if (depthCache.has(node.id)) return depthCache.get(node.id);
        if (visiting.has(node.id)) return 0;
        visiting.add(node.id);
        let d = 0;
        if (node.parentId && nodeById.has(node.parentId)) {
            d = getDepth(nodeById.get(node.parentId)) + 1;
        }
        visiting.delete(node.id);
        depthCache.set(node.id, d);
        return d;
    }

    const occupied = new Set();
    const positions = new Map();
    const colNextInMain = new Map();

    const sorted = [...nodes].sort((a, b) => getDepth(a) - getDepth(b));
    for (const node of sorted) {
        const hasManualPos = Number.isFinite(Number(node.x)) && Number.isFinite(Number(node.y));
        if (hasManualPos) {
            positions.set(node.id, {
                x: Math.round(Number(node.x)),
                y: Math.round(Number(node.y)),
                width: 228,
                height: 148,
            });
            continue;
        }
        const col = getDepth(node);
        let lane = branchLane.has(node.branchId) ? branchLane.get(node.branchId) : 0;
        if (lane === 0 && !node.parentId && col === 0 && colNextInMain.has(0)) {
            lane = colNextInMain.get(0);
        }
        while (occupied.has(`${col}:${lane}`)) {
            lane += 1;
        }
        occupied.add(`${col}:${lane}`);
        colNextInMain.set(col, lane + 1);

        positions.set(node.id, {
            x: 70 + col * 304,
            y: 72 + lane * 204,
            width: 228,
            height: 148,
        });
    }
    return positions;
}

function pointsToRoundedOrthogonalD(rawPoints, radius = 8) {
    if (!rawPoints || rawPoints.length < 2) return '';
    // 先清理重复点与严格共线点，确保每个拐角都是干净的 90° 横/竖转折
    const cleaned = [];
    for (const pt of rawPoints) {
        const x = Math.round(pt[0]);
        const y = Math.round(pt[1]);
        const last = cleaned[cleaned.length - 1];
        if (last && last[0] === x && last[1] === y) continue;
        if (cleaned.length >= 2) {
            const p2 = cleaned[cleaned.length - 2];
            const p1 = cleaned[cleaned.length - 1];
            const sameX = p2[0] === p1[0] && p1[0] === x;
            const sameY = p2[1] === p1[1] && p1[1] === y;
            if (sameX || sameY) {
                p1[0] = x;
                p1[1] = y;
                continue;
            }
        }
        cleaned.push([x, y]);
    }
    if (cleaned.length < 2) return '';

    const parts = [`M ${cleaned[0][0]} ${cleaned[0][1]}`];
    for (let i = 1; i < cleaned.length - 1; i++) {
        const prev = cleaned[i - 1];
        const curr = cleaned[i];
        const next = cleaned[i + 1];
        const dx1 = curr[0] - prev[0];
        const dy1 = curr[1] - prev[1];
        const dx2 = next[0] - curr[0];
        const dy2 = next[1] - curr[1];
        const len1 = Math.hypot(dx1, dy1);
        const len2 = Math.hypot(dx2, dy2);
        const r = Math.max(0, Math.min(radius, len1 * 0.45, len2 * 0.45));
        if (r < 1) {
            parts.push(`L ${curr[0]} ${curr[1]}`);
            continue;
        }
        const inX = curr[0] - Math.sign(dx1) * r;
        const inY = curr[1] - Math.sign(dy1) * r;
        const outX = curr[0] + Math.sign(dx2) * r;
        const outY = curr[1] + Math.sign(dy2) * r;
        parts.push(`L ${inX.toFixed(1)} ${inY.toFixed(1)}`);
        parts.push(`Q ${curr[0]} ${curr[1]} ${outX.toFixed(1)} ${outY.toFixed(1)}`);
    }
    const end = cleaned[cleaned.length - 1];
    parts.push(`L ${end[0]} ${end[1]}`);
    return parts.join(' ');
}

function intervalHitsObstacleY(y, xMin, xMax, boxes, ignoreIds) {
    for (const b of boxes) {
        if (ignoreIds.has(b.id)) continue;
        if (b.x + b.width < xMin || b.x > xMax) continue;
        if (y >= b.y - 12 && y <= b.y + b.height + 12) return true;
    }
    return false;
}

function hasBlockingBoxBetween(x1, x2, yLow, yHigh, boxes, ignoreIds) {
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    for (const b of boxes) {
        if (ignoreIds.has(b.id)) continue;
        if (b.x + b.width <= minX + 4 || b.x >= maxX - 4) continue;
        if (b.y <= yHigh + 8 && b.y + b.height >= yLow - 8) return true;
    }
    return false;
}

function pickClearCorridorY(xMin, xMax, preferY, preferDown, boxes, ignoreIds, trackIdx = 0) {
    const trackGap = 11;
    const step = 14;
    const offsets = [];
    for (let k = 0; k <= 40; k++) {
        if (k === 0) offsets.push(0);
        else {
            offsets.push(preferDown ? k * step : -k * step);
            offsets.push(preferDown ? -k * step : k * step);
        }
    }
    for (const off of offsets) {
        const candidate = Math.round(preferY + off + (preferDown ? trackIdx * trackGap : -trackIdx * trackGap));
        if (candidate < 22) continue;
        if (!intervalHitsObstacleY(candidate, xMin, xMax, boxes, ignoreIds)) {
            return candidate;
        }
    }
    let maxBottom = 260;
    for (const b of boxes) maxBottom = Math.max(maxBottom, b.y + b.height);
    return Math.round(maxBottom + 24 + trackIdx * trackGap);
}

function computeOrthogonalEdgeWaypoints(fromBox, toBox, boxes, edgeMeta) {
    const outPortY = Math.round(fromBox.y + fromBox.height * 0.5 + (edgeMeta.outPortOffset || 0));
    const inPortY = Math.round(toBox.y + toBox.height * 0.5 + (edgeMeta.inPortOffset || 0));
    const startX = Math.round(fromBox.x + fromBox.width);
    const arrowTipX = Math.round(toBox.x - 1);
    const lineEndX = arrowTipX - 6;

    const ignoreIds = new Set([fromBox.id, toBox.id]);
    const dx = lineEndX - startX;
    const yMin = Math.min(outPortY, inPortY);
    const yMax = Math.max(outPortY, inPortY);
    const blockedStraight = hasBlockingBoxBetween(startX, lineEndX, yMin, yMax, boxes, ignoreIds);

    // 情况1：前向且中间无卡片阻挡 -> 直接水平线或经典三段直角折线（横 -> 竖 -> 横）
    if (dx >= 26 && !blockedStraight) {
        if (Math.abs(outPortY - inPortY) <= 2) {
            return {
                points: [[startX, outPortY], [lineEndX, outPortY]],
                startPoint: [startX, outPortY],
                arrowTip: [arrowTipX, outPortY],
                isDetour: false,
            };
        }
        const turnX = Math.round(startX + Math.max(18, Math.min(dx - 18, dx * 0.5 + (edgeMeta.midShift || 0))));
        return {
            points: [[startX, outPortY], [turnX, outPortY], [turnX, inPortY], [lineEndX, inPortY]],
            startPoint: [startX, outPortY],
            arrowTip: [arrowTipX, inPortY],
            isDetour: false,
        };
    }

    // 情况2：跨越多张卡片或逆向/错叠连接 -> 横平竖直绕行无遮挡水平走廊（横 -> 竖 -> 横走廊 -> 竖 -> 横）
    const exitX = Math.round(startX + 20 + (edgeMeta.outSlot || 0) * 9);
    const enterX = Math.round(lineEndX - 20 - (edgeMeta.inSlot || 0) * 9);
    const spanMinX = Math.min(exitX, enterX) - 10;
    const spanMaxX = Math.max(exitX, enterX) + 10;

    // 若起止卡在 X 上近邻/错叠且上下之间存在充裕竖向夹层，优先走两卡中间夹层水平通道，利落不擦边
    const upperBottom = Math.min(fromBox.y + fromBox.height, toBox.y + toBox.height);
    const lowerTop = Math.max(fromBox.y, toBox.y);
    const hasMidGap = lowerTop - upperBottom >= 24;
    const preferDown = hasMidGap ? false : fromBox.y >= toBox.y;
    const anchorY = hasMidGap
        ? Math.round((upperBottom + lowerTop) * 0.5)
        : (preferDown
            ? Math.max(fromBox.y + fromBox.height, toBox.y + toBox.height) + 22
            : Math.min(fromBox.y, toBox.y) - 24);
    const corridorY = pickClearCorridorY(
        spanMinX,
        spanMaxX,
        anchorY,
        hasMidGap ? true : preferDown,
        boxes,
        ignoreIds,
        edgeMeta.corridorTrack || 0
    );

    return {
        points: [
            [startX, outPortY],
            [exitX, outPortY],
            [exitX, corridorY],
            [enterX, corridorY],
            [enterX, inPortY],
            [lineEndX, inPortY],
        ],
        startPoint: [startX, outPortY],
        arrowTip: [arrowTipX, inPortY],
        isDetour: true,
    };
}

function getVisibleTimelineNodes(tl) {
    if (!tl) return [];
    return (tl.nodes || []).filter(n => {
        if (state.tlBranchFilter !== 'all' && n.branchId !== state.tlBranchFilter) return false;
        if (state.tlMajorOnly && !n.isMajor) return false;
        return true;
    });
}

function getTimelineRenderSignature() {
    return `${state.currentBookId || ''}|${state.tlRenderVersion || 0}|${state.tlBranchFilter}|${state.tlCharFilter}|${state.tlMajorOnly ? 1 : 0}`;
}

function stopTimelineAnim() {
    if (state.tlAnimRaf) {
        cancelAnimationFrame(state.tlAnimRaf);
        state.tlAnimRaf = 0;
    }
}

function markTimelineInteracting(ms = 160) {
    const vp = $('tl-viewport');
    if (vp) vp.classList.add('tl-interacting');
    if (state.tlInteractTimer) clearTimeout(state.tlInteractTimer);
    if (ms > 0) {
        state.tlInteractTimer = setTimeout(() => {
            state.tlInteractTimer = 0;
            $('tl-viewport')?.classList.remove('tl-interacting');
        }, ms);
    }
}

function applyTimelineTransform() {
    const stage = $('tl-stage');
    if (stage) {
        stage.style.transform = `translate3d(${state.tlPanX.toFixed(2)}px, ${state.tlPanY.toFixed(2)}px, 0) scale(${state.tlScale.toFixed(4)})`;
    }
    const labelText = `${Math.round(state.tlScale * 100)}%`;
    if (state.tlZoomLabelText !== labelText) {
        state.tlZoomLabelText = labelText;
        const zoomEl = $('tl-zoom-label');
        if (zoomEl) zoomEl.textContent = labelText;
    }
}

function setTimelineViewImmediate(scale, panX, panY) {
    stopTimelineAnim();
    const s = Math.max(0.1, Math.min(2.0, Number(scale) || 1));
    state.tlScale = s;
    state.tlPanX = Number(panX) || 0;
    state.tlPanY = Number(panY) || 0;
    state.tlTargetScale = s;
    state.tlTargetPanX = state.tlPanX;
    state.tlTargetPanY = state.tlPanY;
    applyTimelineTransform();
}

function animateTimelineTo(targetScale, targetPanX, targetPanY, duration = 140) {
    stopTimelineAnim();
    const tS = Math.max(0.1, Math.min(2.0, Number(targetScale) || 1));
    const tX = Number(targetPanX) || 0;
    const tY = Number(targetPanY) || 0;
    const sS = state.tlScale;
    const sX = state.tlPanX;
    const sY = state.tlPanY;
    state.tlTargetScale = tS;
    state.tlTargetPanX = tX;
    state.tlTargetPanY = tY;

    if (Math.abs(tS - sS) < 0.0005 && Math.abs(tX - sX) < 0.5 && Math.abs(tY - sY) < 0.5) {
        setTimelineViewImmediate(tS, tX, tY);
        return;
    }

    markTimelineInteracting(duration + 60);
    const startTime = performance.now();
    const step = () => {
        const elapsed = performance.now() - startTime;
        const p = Math.min(1, elapsed / duration);
        const ease = 1 - Math.pow(1 - p, 3);
        state.tlScale = sS + (tS - sS) * ease;
        state.tlPanX = sX + (tX - sX) * ease;
        state.tlPanY = sY + (tY - sY) * ease;
        applyTimelineTransform();

        if (p >= 1) {
            state.tlScale = tS;
            state.tlPanX = tX;
            state.tlPanY = tY;
            state.tlAnimRaf = 0;
            applyTimelineTransform();
            return;
        }
        state.tlAnimRaf = requestAnimationFrame(step);
    };
    state.tlAnimRaf = requestAnimationFrame(step);
}

function zoomTimelineAroundPoint(nextScale, anchorX, anchorY, { immediate = false } = {}) {
    const clamped = Math.max(0.1, Math.min(2.0, nextScale));
    const baseS = state.tlAnimRaf ? state.tlTargetScale : state.tlScale;
    const baseX = state.tlAnimRaf ? state.tlTargetPanX : state.tlPanX;
    const baseY = state.tlAnimRaf ? state.tlTargetPanY : state.tlPanY;
    const worldX = (anchorX - baseX) / (baseS || 1);
    const worldY = (anchorY - baseY) / (baseS || 1);
    const nextPanX = anchorX - worldX * clamped;
    const nextPanY = anchorY - worldY * clamped;
    if (immediate) setTimelineViewImmediate(clamped, nextPanX, nextPanY);
    else animateTimelineTo(clamped, nextPanX, nextPanY);
}

function syncTimelineEdgeHighlight(focusNodeId = null, focusEdgeEl = null) {
    const edgesEl = $('tl-edges');
    const records = state.tlEdgeRecords || [];
    const targetId = focusNodeId || state.tlSelectedId || null;
    const hasFocus = Boolean(focusEdgeEl || targetId);

    if (edgesEl) {
        edgesEl.classList.toggle('has-focus', hasFocus);
    }

    for (const rec of records) {
        const hit = !hasFocus
            ? false
            : (focusEdgeEl ? rec.g === focusEdgeEl : (rec.fromId === targetId || rec.toId === targetId));
        if (rec.isHighlighted !== hit) {
            rec.isHighlighted = hit;
            rec.g.classList.toggle('highlighted', hit);
        }
    }
}

function syncTimelineSelectionUI(nextSelectedId) {
    const prevId = state.tlSelectedId || null;
    state.tlSelectedId = nextSelectedId || null;
    const cardMap = state.tlCardMap;
    if (prevId && prevId !== state.tlSelectedId && cardMap?.has(prevId)) {
        cardMap.get(prevId).classList.remove('selected');
    }
    if (state.tlSelectedId && cardMap?.has(state.tlSelectedId)) {
        cardMap.get(state.tlSelectedId).classList.add('selected');
    }
    syncTimelineEdgeHighlight();
}

function computeEdgeBoxBounds(points) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of points) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
    }
    return { minX, maxX, minY, maxY };
}

function applyEdgeGeometryToRecord(rec, routed, d) {
    const b = computeEdgeBoxBounds(routed.points);
    rec.isDetour = routed.isDetour;
    rec.minX = b.minX;
    rec.maxX = b.maxX;
    rec.minY = b.minY;
    rec.maxY = b.maxY;

    if (rec.lastD !== d) {
        rec.lastD = d;
        rec.hitPath.setAttribute('d', d);
        rec.visiblePath.setAttribute('d', d);
    }
    const sx = String(routed.startPoint[0]);
    const sy = String(routed.startPoint[1]);
    if (rec.lastSx !== sx) {
        rec.lastSx = sx;
        rec.startDot.setAttribute('cx', sx);
    }
    if (rec.lastSy !== sy) {
        rec.lastSy = sy;
        rec.startDot.setAttribute('cy', sy);
    }
    const [ax, ay] = routed.arrowTip;
    const arrowPts = `${ax - 8},${ay - 4} ${ax},${ay} ${ax - 8},${ay + 4}`;
    if (rec.lastArrowPts !== arrowPts) {
        rec.lastArrowPts = arrowPts;
        rec.arrow.setAttribute('points', arrowPts);
    }
}

function boxesOverlapLoose(aMinX, aMaxX, aMinY, aMaxY, b) {
    if (!b) return false;
    return !(aMaxX < b.x - 16 || aMinX > b.x + b.width + 16 || aMaxY < b.y - 16 || aMinY > b.y + b.height + 16);
}

function updateTimelineEdgesFast(movedNodeId = null, prevMovedBox = null) {
    const tl = state.timeline;
    const edgesEl = $('tl-edges');
    const positions = state.tlNodePositions;
    const records = state.tlEdgeRecords;
    if (!tl || !edgesEl || !positions || !records) return;

    const visibleNodes = getVisibleTimelineNodes(tl);
    const boxes = [];
    const boxMap = new Map();
    for (const node of visibleNodes) {
        const p = positions.get(node.id);
        if (p) {
            const box = { id: node.id, x: p.x, y: p.y, width: p.width, height: p.height };
            boxes.push(box);
            boxMap.set(node.id, box);
        }
    }
    const movedNowBox = movedNodeId ? boxMap.get(movedNodeId) : null;

    let maxX = state.tlSvgMaxX || 960;
    let maxY = state.tlSvgMaxY || 580;
    if (movedNowBox) {
        maxX = Math.max(maxX, movedNowBox.x + movedNowBox.width + 220);
        maxY = Math.max(maxY, movedNowBox.y + movedNowBox.height + 220);
    }

    for (const rec of records) {
        const fromBox = boxMap.get(rec.fromId);
        const toBox = boxMap.get(rec.toId);
        if (!fromBox || !toBox) continue;

        if (movedNodeId && rec.fromId !== movedNodeId && rec.toId !== movedNodeId && !rec.isDetour) {
            const touchedOld = boxesOverlapLoose(rec.minX, rec.maxX, rec.minY, rec.maxY, prevMovedBox);
            const touchedNew = boxesOverlapLoose(rec.minX, rec.maxX, rec.minY, rec.maxY, movedNowBox);
            if (!touchedOld && !touchedNew) continue;
        }

        const routed = computeOrthogonalEdgeWaypoints(fromBox, toBox, boxes, rec.meta);
        if (routed.isDetour) {
            for (const p of routed.points) {
                if (p[0] + 120 > maxX) maxX = p[0] + 120;
                if (p[1] + 120 > maxY) maxY = p[1] + 120;
            }
        }
        const d = pointsToRoundedOrthogonalD(routed.points, 8);
        if (!d) continue;
        applyEdgeGeometryToRecord(rec, routed, d);
    }

    if (maxX > state.tlSvgMaxX) {
        state.tlSvgMaxX = maxX;
        edgesEl.setAttribute('width', String(maxX));
    }
    if (maxY > state.tlSvgMaxY) {
        state.tlSvgMaxY = maxY;
        edgesEl.setAttribute('height', String(maxY));
    }
}

function renderTimelineEdgesOnly() {
    const tl = state.timeline;
    const edgesEl = $('tl-edges');
    const positions = state.tlNodePositions;
    if (!tl || !edgesEl || !positions) return;

    const branchColor = new Map(tl.branches.map(b => [b.id, b.color || '#d8b473']));
    const visibleNodes = getVisibleTimelineNodes(tl);
    const visibleIds = new Set(visibleNodes.map(n => n.id));
    const boxes = [];
    const boxMap = new Map();
    for (const node of visibleNodes) {
        const p = positions.get(node.id);
        if (p) {
            const box = { id: node.id, x: p.x, y: p.y, width: p.width, height: p.height };
            boxes.push(box);
            boxMap.set(node.id, box);
        }
    }

    let maxX = 960;
    let maxY = 580;
    boxes.forEach(p => {
        maxX = Math.max(maxX, p.x + p.width + 260);
        maxY = Math.max(maxY, p.y + p.height + 280);
    });

    const rawEdges = [];
    for (const node of visibleNodes) {
        const to = boxMap.get(node.id);
        if (!to) continue;
        const color = branchColor.get(node.branchId) || '#d8b473';
        if (node.parentId && visibleIds.has(node.parentId)) {
            const from = boxMap.get(node.parentId);
            if (from) {
                rawEdges.push({
                    kind: 'parent',
                    fromId: node.parentId,
                    toId: node.id,
                    fromBox: from,
                    toBox: to,
                    color,
                    isMajor: Boolean(node.isMajor),
                });
            }
        }
        if (node.mergeToId && visibleIds.has(node.mergeToId)) {
            const target = boxMap.get(node.mergeToId);
            if (target) {
                rawEdges.push({
                    kind: 'merge',
                    fromId: node.id,
                    toId: node.mergeToId,
                    fromBox: to,
                    toBox: target,
                    color,
                    isMajor: false,
                });
            }
        }
    }

    // 同入点/同出点自动分配微错位端口和走廊序号，保证多条线并列时互不覆盖
    const outGroups = new Map();
    const inGroups = new Map();
    rawEdges.forEach((e, idx) => {
        if (!outGroups.has(e.fromId)) outGroups.set(e.fromId, []);
        outGroups.get(e.fromId).push(idx);
        if (!inGroups.has(e.toId)) inGroups.set(e.toId, []);
        inGroups.get(e.toId).push(idx);
    });

    edgesEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    const records = [];
    let detourCounter = 0;
    const ns = 'http://www.w3.org/2000/svg';

    rawEdges.forEach((edge, idx) => {
        const outList = outGroups.get(edge.fromId) || [idx];
        const inList = inGroups.get(edge.toId) || [idx];
        const outPos = outList.indexOf(idx);
        const inPos = inList.indexOf(idx);
        const meta = {
            outPortOffset: outList.length > 1 ? (outPos - (outList.length - 1) / 2) * 12 : 0,
            inPortOffset: inList.length > 1 ? (inPos - (inList.length - 1) / 2) * 12 : 0,
            outSlot: outPos,
            inSlot: inPos,
            midShift: (outPos - (outList.length - 1) / 2) * 8,
            corridorTrack: detourCounter,
        };

        const routed = computeOrthogonalEdgeWaypoints(edge.fromBox, edge.toBox, boxes, meta);
        if (routed.isDetour) {
            detourCounter += 1;
            for (const p of routed.points) {
                maxX = Math.max(maxX, p[0] + 120);
                maxY = Math.max(maxY, p[1] + 120);
            }
        }

        const d = pointsToRoundedOrthogonalD(routed.points, 8);
        if (!d) return;

        const g = document.createElementNS(ns, 'g');
        g.setAttribute('class', 'tl-edge-group');
        g.dataset.fromId = edge.fromId;
        g.dataset.toId = edge.toId;

        const hitPath = document.createElementNS(ns, 'path');
        hitPath.setAttribute('class', 'tl-edge-hit');
        hitPath.setAttribute('fill', 'none');
        hitPath.setAttribute('stroke', 'transparent');
        hitPath.setAttribute('stroke-width', '12');
        hitPath.style.pointerEvents = 'stroke';

        const visiblePath = document.createElementNS(ns, 'path');
        visiblePath.setAttribute('class', 'tl-edge-line');
        visiblePath.setAttribute('fill', 'none');
        visiblePath.setAttribute('stroke', edge.color);
        visiblePath.setAttribute('stroke-width', edge.kind === 'parent' && edge.isMajor ? '2.6' : '2');
        visiblePath.setAttribute('stroke-opacity', edge.kind === 'merge' ? '0.84' : '0.88');
        visiblePath.setAttribute('stroke-linejoin', 'round');
        visiblePath.setAttribute('stroke-linecap', 'round');
        if (edge.kind === 'merge') visiblePath.setAttribute('stroke-dasharray', '7 5');

        const startDot = document.createElementNS(ns, 'circle');
        startDot.setAttribute('r', '3.2');
        startDot.setAttribute('fill', edge.color);

        const arrow = document.createElementNS(ns, 'polygon');
        arrow.setAttribute('fill', edge.color);

        const rec = {
            fromId: edge.fromId,
            toId: edge.toId,
            meta,
            g,
            hitPath,
            visiblePath,
            startDot,
            arrow,
            isDetour: routed.isDetour,
            isHighlighted: false,
            minX: 0,
            maxX: 0,
            minY: 0,
            maxY: 0,
            lastD: '',
            lastSx: '',
            lastSy: '',
            lastArrowPts: '',
        };
        applyEdgeGeometryToRecord(rec, routed, d);

        g.append(hitPath, visiblePath, startDot, arrow);
        frag.appendChild(g);
        records.push(rec);
    });

    edgesEl.appendChild(frag);
    state.tlEdgeRecords = records;
    state.tlSvgMaxX = maxX;
    state.tlSvgMaxY = maxY;
    edgesEl.setAttribute('width', String(maxX));
    edgesEl.setAttribute('height', String(maxY));
    syncTimelineEdgeHighlight();
}

function renderTimelineView() {
    const tl = state.timeline;
    if (!tl) return;

    state.tlRenderVersion = (state.tlRenderVersion || 0) + 1;
    state.tlRenderedSig = getTimelineRenderSignature();

    const branchSel = $('tl-branch-filter');
    const prevBranch = state.tlBranchFilter;
    branchSel.innerHTML = '<option value="all">全部分支</option>' +
        tl.branches.map(b => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`).join('');
    branchSel.value = tl.branches.some(b => b.id === prevBranch) ? prevBranch : 'all';

    const charSet = new Set();
    tl.nodes.forEach(n => (n.characters || []).forEach(c => charSet.add(c)));
    const charSel = $('tl-char-filter');
    const prevChar = state.tlCharFilter;
    charSel.innerHTML = '<option value="all">全部角色（高亮联动）</option>' +
        Array.from(charSet).map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    charSel.value = charSet.has(prevChar) ? prevChar : 'all';

    $('tl-legend').innerHTML = tl.branches.map(b =>
        `<span class="tl-legend-item"><i class="tl-legend-dot" style="background:${escapeHtml(b.color)}"></i>${escapeHtml(b.name)}</span>`
    ).join('');

    const branchColor = new Map(tl.branches.map(b => [b.id, b.color || '#d8b473']));
    const positions = computeTimelineLayout(tl);
    state.tlNodePositions = positions;

    const nodesEl = $('tl-nodes');
    nodesEl.innerHTML = '';

    const visibleNodes = getVisibleTimelineNodes(tl);
    const cardMap = new Map();
    const frag = document.createDocumentFragment();

    // 批量构建卡片 Fragment 后一次性挂载并统一测量真实宽高，避免逐个触发强制回流
    for (const node of visibleNodes) {
        const pos = positions.get(node.id);
        if (!pos) continue;
        const color = branchColor.get(node.branchId) || '#d8b473';
        const card = document.createElement('div');
        const charMatch = state.tlCharFilter === 'all' || (node.characters || []).includes(state.tlCharFilter);
        card.className = `tl-node${node.isMajor ? ' major' : ''}${state.tlSelectedId === node.id ? ' selected' : ''}${charMatch ? '' : ' dimmed'}`;
        card.style.left = `${pos.x}px`;
        card.style.top = `${pos.y}px`;
        card.style.setProperty('--node-color', color);
        card.dataset.nodeId = node.id;

        const charTags = (node.characters || []).slice(0, 3).map(c => `<span class="tl-char-chip">${escapeHtml(c)}</span>`).join('');
        card.innerHTML = `
            <div class="tl-node-top">
                <span>${escapeHtml(node.timeLabel || '时间待定')}</span>
                ${node.isMajor ? '<span class="tl-node-star">★ 重大</span>' : ''}
            </div>
            <div class="tl-node-title">${escapeHtml(node.title)}</div>
            <div class="tl-node-tags">${charTags || '<span class="tl-char-chip">未标人物</span>'}</div>
            <div class="tl-node-quick">
                <button class="tl-mini-btn" type="button" data-tl-action="extend">+ 顺延</button>
                <button class="tl-mini-btn" type="button" data-tl-action="fork">⑂ 分支</button>
                <button class="tl-mini-btn danger" type="button" data-tl-action="delete" title="删除此时间节点">✕</button>
            </div>
        `;

        frag.appendChild(card);
        cardMap.set(node.id, card);
    }

    nodesEl.appendChild(frag);
    state.tlCardMap = cardMap;

    for (const [id, card] of cardMap.entries()) {
        const p = positions.get(id);
        if (!p) continue;
        if (card.offsetWidth > 0) p.width = card.offsetWidth;
        if (card.offsetHeight > 0) p.height = card.offsetHeight;
    }

    renderTimelineEdgesOnly();
    applyTimelineTransform();
    updateTimelineEmptyState(tl.nodes.length, visibleNodes.length);
    updateTimelineToolbarState();
}

function relayoutTimelineNodes() {
    if (!state.timeline?.nodes?.length) return;
    pushTimelineUndoSnapshot();
    state.timeline.nodes.forEach(n => {
        delete n.x;
        delete n.y;
    });
    state.tlDirty = true;
    renderTimelineView();
    toast('已清除手动坐标，按分支轨道重新整齐排布');
}

function updateTimelineEmptyState(totalCount, visibleCount) {
    const el = $('tl-empty-state');
    if (!el) return;
    if (visibleCount > 0) {
        el.hidden = true;
        return;
    }
    el.hidden = false;
    const titleEl = $('tl-empty-title');
    const descEl = $('tl-empty-desc');
    const addBtn = $('tl-empty-add-btn');
    const resetBtn = $('tl-empty-reset-btn');
    if (totalCount === 0) {
        if (titleEl) titleEl.textContent = '当前作品尚未建立时间线节点';
        if (descEl) descEl.textContent = '点击下方按钮建立第一个时间节点，也可以从节点卡片拉出暗线、分支或合流回主线。';
        if (addBtn) addBtn.hidden = false;
        if (resetBtn) resetBtn.hidden = true;
    } else {
        if (titleEl) titleEl.textContent = '当前筛选条件下没有匹配节点';
        if (descEl) descEl.textContent = `全书共有 ${totalCount} 个时间节点，可点击重置筛选条件查看完整脉络。`;
        if (addBtn) addBtn.hidden = true;
        if (resetBtn) resetBtn.hidden = false;
    }
}

function fitAllTimelineView({ animate = true } = {}) {
    const vp = $('tl-viewport');
    const positions = state.tlNodePositions;
    if (!vp || !positions || positions.size === 0) {
        if (animate) animateTimelineTo(1, 48, 64);
        else setTimelineViewImmediate(1, 48, 64);
        return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const visibleIds = new Set(Array.from(state.tlCardMap?.keys() || []));
    positions.forEach((p, id) => {
        if (visibleIds.size > 0 && !visibleIds.has(id)) return;
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x + p.width);
        maxY = Math.max(maxY, p.y + p.height);
    });
    if (!Number.isFinite(minX)) return;
    const vw = Math.max(320, vp.clientWidth - 96);
    const vh = Math.max(240, vp.clientHeight - 104);
    const contentW = Math.max(240, maxX - minX);
    const contentH = Math.max(160, maxY - minY);
    const rawRatio = Math.min(vw / contentW, vh / contentH);
    const scale = Math.max(0.1, Math.min(1.05, Math.floor(rawRatio * 100) / 100));
    const panX = Math.round(48 - minX * scale + Math.max(0, (vw - contentW * scale) / 2));
    const panY = Math.round(56 - minY * scale + Math.max(0, (vh - contentH * scale) / 2));
    if (animate) animateTimelineTo(scale, panX, panY);
    else setTimelineViewImmediate(scale, panX, panY);
}

function updateTimelineToolbarState() {
    $('tl-save-btn').disabled = !state.tlDirty;
    $('tl-dirty-dot').hidden = !state.tlDirty;
    const undoBtn = $('tl-undo-btn');
    if (undoBtn) undoBtn.disabled = state.tlUndoStack.length === 0;
}

function pushTimelineUndoSnapshot() {
    if (!state.timeline) return;
    state.tlUndoStack.push({
        timeline: structuredClone(state.timeline),
        selectedId: state.tlSelectedId,
        dirty: state.tlDirty,
    });
    if (state.tlUndoStack.length > 20) state.tlUndoStack.shift();
}

function undoTimelineChange() {
    const snap = state.tlUndoStack.pop();
    if (!snap) return;
    state.timeline = snap.timeline;
    state.tlDirty = true;
    const hasSelected = Boolean(snap.selectedId && state.timeline.nodes.some(n => n.id === snap.selectedId));
    state.tlSelectedId = hasSelected ? snap.selectedId : null;
    renderTimelineView();
    if (hasSelected) {
        openTimelineDrawer(snap.selectedId);
    } else {
        $('tl-drawer').hidden = true;
    }
    toast('已撤回上一步时间线改动');
}

function openTimelineDrawer(nodeId) {
    const tl = state.timeline;
    const node = tl?.nodes.find(n => n.id === nodeId);
    if (!node) return;
    syncTimelineSelectionUI(nodeId);

    $('tln-branch').innerHTML = tl.branches.map(b =>
        `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`
    ).join('');

    const otherNodes = tl.nodes.filter(n => n.id !== nodeId);
    const nodeOpts = '<option value="">（无 / 独立起点）</option>' +
        otherNodes.map(n => `<option value="${escapeHtml(n.id)}">[${escapeHtml(n.timeLabel)}] ${escapeHtml(n.title)}</option>`).join('');
    $('tln-parent').innerHTML = nodeOpts;
    $('tln-merge').innerHTML = '<option value="">（无合流）</option>' +
        otherNodes.map(n => `<option value="${escapeHtml(n.id)}">[${escapeHtml(n.timeLabel)}] ${escapeHtml(n.title)}</option>`).join('');

    $('tln-title').value = node.title || '';
    $('tln-time').value = node.timeLabel || '';
    $('tln-location').value = node.location || '';
    $('tln-branch').value = node.branchId || tl.branches[0]?.id || 'main';
    $('tln-chapter').value = node.chapterRef || '';
    $('tln-parent').value = node.parentId || '';
    $('tln-merge').value = node.mergeToId || '';
    $('tln-major').checked = Boolean(node.isMajor);
    $('tln-chars').value = (node.characters || []).join(', ');
    $('tln-cause').value = node.cause || '';
    $('tln-desc').value = node.description || '';
    $('tln-outcome').value = node.outcome || '';

    $('tl-drawer').hidden = false;
}

function addChildTimelineNode(parentId, branchId) {
    const tl = state.timeline;
    if (!tl) return;
    pushTimelineUndoSnapshot();
    const newId = `n-${Date.now()}`;
    const newNode = {
        id: newId,
        title: '新时间事件',
        timeLabel: '待定时间',
        location: '',
        branchId: branchId || tl.branches[0]?.id || 'main',
        parentId: parentId || null,
        mergeToId: null,
        isMajor: false,
        characters: [],
        cause: '',
        description: '',
        outcome: '',
        chapterRef: '',
    };
    tl.nodes.push(newNode);
    state.tlDirty = true;
    state.tlSelectedId = newId;
    renderTimelineView();
    openTimelineDrawer(newId);
    toast('已新增时间节点，可在右侧编辑，误加点右下“🗑 删除节点”或卡片右上“✕”即可删去');
}

function forkTimelineNode(parentId) {
    const tl = state.timeline;
    if (!tl) return;
    let sideBranch = tl.branches.find(b => b.id !== 'main');
    if (!sideBranch) {
        pushTimelineUndoSnapshot();
        sideBranch = { id: `branch-${Date.now()}`, name: '新支线推演', type: 'whatif', color: '#c9a4ff' };
        tl.branches.push(sideBranch);
    }
    const parent = tl.nodes.find(n => n.id === parentId);
    const branchId = parent?.branchId === sideBranch.id && tl.branches.length > 2
        ? tl.branches[2].id
        : sideBranch.id;
    addChildTimelineNode(parentId, branchId);
}

function deleteTimelineNode(nodeId) {
    const tl = state.timeline;
    if (!tl || !nodeId) return;
    const target = tl.nodes.find(n => n.id === nodeId);
    if (!target) return;

    const directChildren = tl.nodes.filter(n => n.parentId === nodeId);
    const isFreshPlaceholder =
        target.title === '新时间事件'
        && !target.cause
        && !target.description
        && !target.outcome
        && !target.chapterRef
        && !target.location
        && (target.characters || []).length === 0
        && directChildren.length === 0;

    if (!isFreshPlaceholder) {
        const msg = directChildren.length > 0
            ? `确定删除节点「${target.title}」吗？\n它的 ${directChildren.length} 个后续子节点将自动接回它的前置父节点（可在保存前随时点“↩ 撤回”恢复）。`
            : `确定删除节点「${target.title}」吗？（保存前可随时点“↩ 撤回”恢复）`;
        if (!window.confirm(msg)) return;
    }

    pushTimelineUndoSnapshot();
    const fallbackParentId = target.parentId || null;
    tl.nodes = tl.nodes
        .filter(n => n.id !== nodeId)
        .map(n => ({
            ...n,
            parentId: n.parentId === nodeId ? fallbackParentId : n.parentId,
            mergeToId: n.mergeToId === nodeId ? null : n.mergeToId,
        }));

    if (state.tlSelectedId === nodeId) {
        state.tlSelectedId = null;
        $('tl-drawer').hidden = true;
    }
    state.tlDirty = true;
    renderTimelineView();
    toast(`已删除节点「${target.title}」（点“↩ 撤回”可恢复，记得点“保存时间线”落盘）`);
}

async function saveTimelineToDisk() {
    if (!state.currentBookId || !state.timeline) return;
    try {
        const res = await call(api.novelSaveTimeline(state.currentBookId, state.timeline, '在思维导图画布更新事件节点与分支'));
        state.timeline = structuredClone(res.timeline);
        state.tlDirty = false;
        state.tlUndoStack = [];
        renderTimelineView();
        toast('时间线导图已保存，并已同步生成文本表格与修改记录');
        await enterBookWorkspace(state.currentBookId, { keepTab: true, keepFile: true });
    } catch (error) {
        toast(`保存时间线失败：${error.message}`, 'error');
    }
}

// ==================== 子视图 C：修改记录协同（直显改动前/后段落高亮对照） ====================

function renderInlineDiffPairHtml(beforeStr, afterStr) {
    const a = String(beforeStr || '');
    const b = String(afterStr || '');
    if (/^（(?:原无此段|新建文档)/.test(a) || /^（已删去/.test(b)) {
        return {
            beforeHtml: escapeHtml(a),
            afterHtml: escapeHtml(b),
        };
    }
    const charsA = Array.from(a);
    const charsB = Array.from(b);
    let prefix = 0;
    while (prefix < charsA.length && prefix < charsB.length && charsA[prefix] === charsB[prefix]) {
        prefix++;
    }
    let suffix = 0;
    while (suffix < (charsA.length - prefix) && suffix < (charsB.length - prefix)
        && charsA[charsA.length - 1 - suffix] === charsB[charsB.length - 1 - suffix]) {
        suffix++;
    }
    const head = escapeHtml(charsA.slice(0, prefix).join(''));
    const tail = escapeHtml(charsA.slice(charsA.length - suffix).join(''));
    const midDel = charsA.slice(prefix, charsA.length - suffix).join('');
    const midIns = charsB.slice(prefix, charsB.length - suffix).join('');
    return {
        beforeHtml: `${head}${midDel ? `<span class="diff-hl-del">${escapeHtml(midDel)}</span>` : ''}${tail}`,
        afterHtml: `${head}${midIns ? `<span class="diff-hl-ins">${escapeHtml(midIns)}</span>` : ''}${tail}`,
    };
}

function renderEditLogs() {
    const listEl = $('editlogs-list');
    const logs = state.workspace?.editLogs || [];
    listEl.innerHTML = '';
    if (logs.length === 0) {
        listEl.innerHTML = '<div class="empty-state"><p>暂无手动修改记录。当你在阅读页直改、双栏编辑或时间线导图里保存修改后，变更段落与前后对照会直接显示在这里。</p></div>';
        return;
    }

    logs.forEach(item => {
        const card = document.createElement('div');
        card.className = 'log-card';
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const diffsHtml = changes.length
            ? `<div class="log-diff-list">${changes.map((ch, idx) => {
                const { beforeHtml, afterHtml } = renderInlineDiffPairHtml(ch.before, ch.after);
                return `
                    <div class="log-diff-item">
                        <div class="log-diff-loc">改动段落 ${idx + 1} · ${escapeHtml(ch.location || item.filePath)}</div>
                        <div class="log-diff-before"><span class="log-diff-tag">- 改动前</span>${beforeHtml}</div>
                        <div class="log-diff-after"><span class="log-diff-tag">+ 改动后</span>${afterHtml}</div>
                    </div>
                `;
            }).join('')}</div>`
            : '';

        card.innerHTML = `
            <div class="log-card-head">
                <div>
                    <div>
                        <span class="log-status-pill ${item.status}">${escapeHtml(item.statusLabel)}</span>
                        <strong>${escapeHtml(item.action)}</strong> · <code>${escapeHtml(item.filePath)}</code>
                        <span class="muted">（${escapeHtml(item.time)}）</span>
                    </div>
                    <div style="margin-top:6px;">摘要：${escapeHtml(item.summary)}${item.details ? ` · ${escapeHtml(item.details)}` : ''}</div>
                </div>
                <div class="log-card-actions">
                    <button class="btn mini" type="button" data-jump-file="${escapeHtml(item.filePath)}">定位到文件</button>
                    <button class="btn mini" type="button" data-toggle-log="${escapeHtml(item.id)}">${item.status === 'pending' ? '标为已整理' : '重标待整理'}</button>
                </div>
            </div>
            ${diffsHtml}
        `;
        card.querySelector('[data-jump-file]')?.addEventListener('click', async () => {
            switchSubview('files');
            await openWorkspaceFile(item.filePath);
        });
        card.querySelector('[data-toggle-log]').addEventListener('click', async () => {
            try {
                const updated = await call(api.novelMarkEditLogs(state.currentBookId, [item.id], item.status === 'pending', '手动核销'));
                state.workspace.editLogs = updated;
                updatePendingBadge(updated);
                renderEditLogs();
            } catch (err) {
                toast(err.message, 'error');
            }
        });
        listEl.appendChild(card);
    });
}

async function copyAgentSyncPrompt() {
    const ws = state.workspace;
    if (!ws) return;
    const pending = (ws.editLogs || []).filter(l => l.status === 'pending');
    const detailLines = [];
    pending.forEach(p => {
        detailLines.push(`- [${p.time}] ${p.action} | ${p.filePath} | ${p.summary}`);
        if (Array.isArray(p.changes)) {
            p.changes.forEach((ch, idx) => {
                detailLines.push(`  - 段落 ${idx + 1}【${ch.location}】改动前：${ch.before}`);
                detailLines.push(`  - 段落 ${idx + 1}【${ch.location}】改动后：${ch.after}`);
            });
        }
    });
    const lines = [
        `惊鸿，请帮我整理小说《${ws.book.title}》我在书库插件里新做的修改记录，并检查同步关联设定、人物得失与时间线：`,
        `书库目录：D:\\小说\\${ws.book.id}`,
        pending.length ? `待整理记录（共 ${pending.length} 条）：` : '当前暂无待整理条目，请直接读取最新 11_用户修改记录.md 核对：',
        ...detailLines,
    ];
    try {
        await navigator.clipboard.writeText(lines.join('\n'));
        toast('已复制给惊鸿的整理提示词（含改动前后段落对照），切回聊天窗直接粘贴即可！');
    } catch (_err) {
        toast('剪贴板写入受限，请直接告诉惊鸿「整理《' + ws.book.title + '》的 11_用户修改记录.md」');
    }
}

function hideInlineSelectionEditor() {
    const box = $('inline-selection-editor');
    if (box) box.hidden = true;
    state.iseContext = null;
}

function openInlineSelectionEditor(ctx) {
    if (!ctx || !state.activeFilePath) return;
    if (state.fileReadonly) return toast('当前为历史只读快照，不能直接修改', 'error');
    if (/\.json$/i.test(state.activeFilePath) || state.activeFilePath === '11_用户修改记录.md') {
        return toast('此类系统数据文件请在时间线导图或双栏源码框修改');
    }
    const loc = locateTextRangeInSource(state.currentContent, ctx.text, ctx.startOffset, ctx.endOffset);
    if (!loc) {
        return toast('选中范围跨越了复杂格式标记，建议直接双击该段落原地修改或切至「双栏」精细调整', 'error');
    }

    const box = $('inline-selection-editor');
    const origSlice = state.currentContent.slice(loc.start, loc.end);
    state.iseContext = {
        relPath: state.activeFilePath,
        start: loc.start,
        end: loc.end,
        origText: origSlice,
        rect: ctx.rect,
    };

    hideSelectionActionBar();
    $('ise-orig-preview').textContent = `原文：${origSlice}`;
    $('ise-input').value = origSlice;
    $('ise-remark').value = '';
    box.hidden = false;

    const bw = box.offsetWidth || 400;
    const bh = box.offsetHeight || 220;
    const rect = ctx.rect || { left: 260, right: 340, top: 180, bottom: 204 };
    let left = (rect.left + rect.right) / 2 - bw / 2;
    let top = rect.top - bh - 12;
    if (top < 56) top = rect.bottom + 12;
    left = Math.max(12, Math.min(window.innerWidth - bw - 12, left));
    top = Math.max(54, Math.min(window.innerHeight - bh - 14, top));
    box.style.left = `${Math.round(left)}px`;
    box.style.top = `${Math.round(top)}px`;

    $('ise-input').focus();
    $('ise-input').select();
}

async function commitInlineSelectionEdit(autoSave = false) {
    const ctx = state.iseContext;
    if (!ctx || ctx.relPath !== state.activeFilePath) return hideInlineSelectionEditor();
    const newText = $('ise-input').value;
    if (newText === ctx.origText) {
        hideInlineSelectionEditor();
        return;
    }
    const loc = locateTextRangeInSource(state.currentContent, ctx.origText, ctx.start, ctx.end);
    if (!loc) {
        toast('原文已被其他操作改动，请重新划选后再修改', 'error');
        return hideInlineSelectionEditor();
    }
    const remark = $('ise-remark').value.trim();
    const updated = `${state.currentContent.slice(0, loc.start)}${newText}${state.currentContent.slice(loc.end)}`;
    hideInlineSelectionEditor();
    updateCurrentContentDraft(updated, { flashStart: loc.start, autoRemark: remark });

    if (autoSave) {
        await saveCurrentFile();
    } else {
        toast('已在阅读页应用文字改动，满意后点击底部“保存并记录修改”');
    }
}

// ==================== 划词浮动条与 Agent 对话改稿小窗 ====================

function hideSelectionActionBar() {
    const bar = $('selection-action-bar');
    if (bar) bar.hidden = true;
}

function getPreviewSelectionContext() {
    const preview = $('markdown-preview');
    const sel = window.getSelection?.();
    if (!preview || !sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!preview.contains(range.commonAncestorContainer)) return null;
    const text = sel.toString();
    if (text.trim().length < 2) return null;
    const rect = range.getBoundingClientRect();
    return { text, startOffset: -1, endOffset: -1, source: 'preview', rect };
}

function getSourceSelectionContext(fallbackClientPos) {
    const ta = $('markdown-source');
    if (!ta) return null;
    const start = Number(ta.selectionStart) || 0;
    const end = Number(ta.selectionEnd) || 0;
    if (end <= start) return null;
    const text = ta.value.slice(start, end);
    if (text.trim().length < 2) return null;
    const taRect = ta.getBoundingClientRect();
    const x = fallbackClientPos?.x ?? (taRect.left + taRect.width * 0.5);
    const y = fallbackClientPos?.y ?? (taRect.top + 48);
    return {
        text,
        startOffset: start,
        endOffset: end,
        source: 'textarea',
        rect: { left: x - 40, right: x + 40, top: y - 12, bottom: y + 12, width: 80, height: 24 },
    };
}

function showSelectionActionBar(ctx) {
    const bar = $('selection-action-bar');
    if (!bar || !ctx) return;
    state.pendingSelection = ctx;
    $('sel-char-count').textContent = `${ctx.text.trim().length} 字`;
    bar.hidden = false;

    const barRect = bar.getBoundingClientRect();
    const bw = barRect.width || 300;
    const bh = barRect.height || 36;
    let left = (ctx.rect.left + ctx.rect.right) / 2 - bw / 2;
    let top = ctx.rect.top - bh - 10;
    if (top < 56) top = ctx.rect.bottom + 10;
    left = Math.max(12, Math.min(window.innerWidth - bw - 12, left));
    top = Math.max(54, Math.min(window.innerHeight - bh - 14, top));
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(top)}px`;
}

function locateTextRangeInSource(content, selectedText, hintStart = -1, hintEnd = -1) {
    const src = String(content || '');
    const target = String(selectedText || '');
    if (!target) return null;
    if (hintStart >= 0 && hintEnd > hintStart && src.slice(hintStart, hintEnd) === target) {
        return { start: hintStart, end: hintEnd, exact: true };
    }
    const first = src.indexOf(target);
    if (first !== -1) {
        const second = src.indexOf(target, first + target.length);
        if (second === -1) return { start: first, end: first + target.length, exact: true };
        return { start: first, end: first + target.length, ambiguous: true };
    }
    // 当用户在阅读模式划选时，Markdown 原文可能含 **、_、` 或换行差异：做模糊锚点回查
    const trimmedLines = target.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (trimmedLines.length === 1) {
        const idx = src.indexOf(trimmedLines[0]);
        if (idx !== -1 && src.indexOf(trimmedLines[0], idx + 1) === -1) {
            return { start: idx, end: idx + trimmedLines[0].length, exact: true };
        }
    } else if (trimmedLines.length > 1) {
        const sIdx = src.indexOf(trimmedLines[0]);
        const lastLine = trimmedLines[trimmedLines.length - 1];
        const eIdx = sIdx !== -1 ? src.indexOf(lastLine, sIdx + trimmedLines[0].length) : -1;
        if (sIdx !== -1 && eIdx !== -1 && (eIdx - sIdx) < target.length * 2.5 + 120) {
            return { start: sIdx, end: eIdx + lastLine.length, exact: false };
        }
    }
    return null;
}

async function ensureAgentsAndModelsLoaded() {
    if (state.acLoaded) return;
    const [agents, models] = await Promise.all([
        call(api.novelListAgents()).catch(() => []),
        call(api.novelListModels()).catch(() => [{ id: 'VCPModelAuto', name: 'VCPModelAuto（智能语义路由）' }]),
    ]);
    state.acAgents = Array.isArray(agents) && agents.length
        ? agents
        : [{ id: 'vcptoolbox:惊鸿', name: '惊鸿', avatarUrl: null, model: 'VCPModelAuto' }];
    state.acModels = Array.isArray(models) && models.length
        ? models
        : [{ id: 'VCPModelAuto', name: 'VCPModelAuto（智能语义路由）' }];
    state.acLoaded = true;

    const agentSel = $('ac-agent-select');
    agentSel.innerHTML = state.acAgents
        .map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`)
        .join('');
    if (!state.acAgentId || !state.acAgents.some(a => a.id === state.acAgentId)) {
        state.acAgentId = state.acAgents[0].id;
    }
    agentSel.value = state.acAgentId;

    const modelSel = $('ac-model-select');
    modelSel.innerHTML = state.acModels
        .map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`)
        .join('');
    if (!state.acModel) {
        const activeAgent = state.acAgents.find(a => a.id === state.acAgentId);
        state.acModel = activeAgent?.model || state.acModels[0]?.id || 'VCPModelAuto';
    }
    if (!state.acModels.some(m => m.id === state.acModel)) {
        modelSel.insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(state.acModel)}">${escapeHtml(state.acModel)}</option>`);
    }
    modelSel.value = state.acModel;
    updateAgentAvatarDisplay();
}

function updateAgentAvatarDisplay() {
    const agent = state.acAgents.find(a => a.id === state.acAgentId) || state.acAgents[0];
    const img = $('ac-agent-avatar');
    const fallback = $('ac-agent-fallback');
    if (!agent || !img || !fallback) return;
    fallback.textContent = (agent.name || '惊').slice(0, 1);
    if (agent.avatarUrl) {
        img.onerror = () => {
            img.hidden = true;
            fallback.hidden = false;
        };
        img.onload = () => {
            img.hidden = false;
            fallback.hidden = true;
        };
        img.src = agent.avatarUrl;
    } else {
        img.hidden = true;
        fallback.hidden = false;
    }
}

function bindContextFromSelection(sel) {
    if (!sel) return false;
    const loc = locateTextRangeInSource(state.currentContent, sel.text, sel.startOffset, sel.endOffset);
    const startOffset = loc ? loc.start : sel.startOffset;
    const endOffset = loc ? loc.end : sel.endOffset;
    state.acContext = {
        bookId: state.currentBookId,
        relPath: state.activeFilePath,
        selectedText: sel.text,
        startOffset,
        endOffset,
        source: sel.source,
        readonly: state.fileReadonly,
    };
    const meta = $('ac-quote-meta');
    const quote = $('ac-quote-text');
    const warn = $('ac-readonly-warn');
    if (meta) {
        const rangeTxt = startOffset >= 0 ? `第 ${startOffset}–${endOffset} 字` : '阅读选区';
        meta.textContent = `${state.activeFilePath || '当前文件'} · ${rangeTxt}（${sel.text.trim().length} 字）`;
    }
    if (quote) quote.textContent = sel.text;
    if (warn) warn.hidden = !state.fileReadonly;
    return true;
}

async function openAgentChatPopover(selectionCtx, quickPrompt = '') {
    if (!selectionCtx || !state.activeFilePath) return;
    bindContextFromSelection(selectionCtx);
    hideSelectionActionBar();
    await ensureAgentsAndModelsLoaded();

    const pop = $('agent-chat-popover');
    pop.hidden = false;
    renderAgentChatMessages();

    if (quickPrompt) {
        $('ac-input').value = '';
        sendAgentChatMessage(quickPrompt);
    } else {
        $('ac-input').focus();
    }
}

function extractRevisionAndBody(rawContent) {
    const text = String(rawContent || '');
    const openIdx = text.indexOf('<revise>');
    if (openIdx === -1) return { displayMd: text, reviseText: null };

    const closeIdx = text.indexOf('</revise>', openIdx + 8);
    const before = text.slice(0, openIdx).trim();
    const reviseText = (closeIdx === -1 ? text.slice(openIdx + 8) : text.slice(openIdx + 8, closeIdx)).trim();
    const after = closeIdx === -1 ? '' : text.slice(closeIdx + 9).trim();
    const displayMd = [before, after].filter(Boolean).join('\n\n');
    return { displayMd, reviseText };
}

function renderAgentChatMessages() {
    const list = $('ac-messages');
    if (!list) return;
    if (!state.acMessages.length) {
        const agent = state.acAgents.find(a => a.id === state.acAgentId);
        list.innerHTML = `<div class="ac-empty-tip">已为「${escapeHtml(agent?.name || '惊鸿')}」锁定选中文本。<br>可以直接提修改要求，或点下方快捷指令；给出的改写稿可一键预览并直接替换回正文。</div>`;
        return;
    }

    list.innerHTML = '';
    state.acMessages.forEach(msg => {
        const item = document.createElement('div');
        item.className = `ac-msg ${msg.role}`;

        if (msg.role === 'user') {
            item.innerHTML = `<div class="ac-bubble">${escapeHtml(msg.content)}</div>`;
        } else {
            const bubble = document.createElement('div');
            bubble.className = 'ac-bubble';
            if (msg.reasoning) {
                bubble.innerHTML += `<details class="ac-think"><summary>思考过程（点击展开）</summary><div class="ac-think-body">${escapeHtml(msg.reasoning)}</div></details>`;
            }
            const { displayMd, reviseText } = extractRevisionAndBody(msg.content);
            if (displayMd) {
                const bodyDiv = document.createElement('div');
                bodyDiv.innerHTML = renderMarkdownSafe(displayMd);
                bubble.appendChild(bodyDiv);
            } else if (!reviseText && !msg.error) {
                const waitSpan = document.createElement('span');
                waitSpan.className = 'muted';
                waitSpan.textContent = state.acStreaming ? '正在构思推敲…' : '（无内容）';
                bubble.appendChild(waitSpan);
            }
            if (msg.error) {
                const errDiv = document.createElement('div');
                errDiv.style.color = 'var(--nv-danger)';
                errDiv.textContent = msg.error;
                bubble.appendChild(errDiv);
            }

            let reviseTextarea = null;
            if (reviseText !== null) {
                const box = document.createElement('div');
                box.className = 'ac-revise-box';
                box.innerHTML = `<div class="ac-revise-tag">✨ 可应用改写稿（支持先微调再替换）</div>`;
                reviseTextarea = document.createElement('textarea');
                reviseTextarea.className = 'ac-revise-editor';
                reviseTextarea.value = reviseText;
                box.appendChild(reviseTextarea);
                bubble.appendChild(box);
            }
            item.appendChild(bubble);

            if (!msg.streaming && (msg.content || reviseText)) {
                const actions = document.createElement('div');
                actions.className = 'ac-msg-actions';

                const getCandidateText = () => (reviseTextarea ? reviseTextarea.value : msg.content).trim();

                const fillBtn = document.createElement('button');
                fillBtn.type = 'button';
                fillBtn.className = 'ac-act-btn primary';
                fillBtn.textContent = '填入编辑器对比';
                fillBtn.disabled = state.fileReadonly;
                fillBtn.addEventListener('click', () => applyRevisionToFile(getCandidateText(), { autoSave: false }));

                const saveBtn = document.createElement('button');
                saveBtn.type = 'button';
                saveBtn.className = 'ac-act-btn';
                saveBtn.textContent = '替换并落盘';
                saveBtn.disabled = state.fileReadonly;
                saveBtn.addEventListener('click', () => applyRevisionToFile(getCandidateText(), { autoSave: true }));

                const appendBtn = document.createElement('button');
                appendBtn.type = 'button';
                appendBtn.className = 'ac-act-btn';
                appendBtn.textContent = '追加到文末';
                appendBtn.disabled = state.fileReadonly;
                appendBtn.addEventListener('click', () => appendSuggestionToFile(getCandidateText()));

                const copyBtn = document.createElement('button');
                copyBtn.type = 'button';
                copyBtn.className = 'ac-act-btn';
                copyBtn.textContent = '复制';
                copyBtn.addEventListener('click', async () => {
                    try {
                        await navigator.clipboard.writeText(getCandidateText());
                        toast('已复制改写文本');
                    } catch {
                        toast('复制失败，请手动选中复制', 'error');
                    }
                });

                actions.append(fillBtn, saveBtn, appendBtn, copyBtn);
                item.appendChild(actions);
            }
        }
        list.appendChild(item);
    });
    list.scrollTop = list.scrollHeight;
}

async function applyRevisionToFile(newText, { autoSave = false } = {}) {
    if (state.fileReadonly) return toast('当前为历史只读快照，无法直接回写', 'error');
    if (!newText) return toast('改写文本为空', 'error');
    const ctx = state.acContext;
    if (!ctx || ctx.relPath !== state.activeFilePath) {
        return toast('当前打开的文件已切换，请先切回原文件或重新“更新选区”', 'error');
    }

    const loc = locateTextRangeInSource(state.currentContent, ctx.selectedText, ctx.startOffset, ctx.endOffset);
    if (!loc) {
        toast('未能在当前文本中唯一定位原选段，请切换到「双栏」在右侧源码精确选中并点击“更新选区”', 'error');
        return;
    }
    if (loc.ambiguous) {
        toast('原文存在多处相同片段，已定位到首处；建议切到「双栏」精细选区对比后保存', 'error');
    }

    const before = state.currentContent.slice(0, loc.start);
    const after = state.currentContent.slice(loc.end);
    const updated = `${before}${newText}${after}`;

    state.currentContent = updated;
    state.fileDirty = state.currentContent !== state.savedContent;
    const ta = $('markdown-source');
    ta.value = updated;
    $('file-dirty-badge').hidden = !state.fileDirty;
    $('save-file-btn').disabled = !state.fileDirty || state.fileReadonly;

    // 同步绑定位置为替换后的新段，支持多轮接力再修改
    state.acContext = {
        ...ctx,
        selectedText: newText,
        startOffset: loc.start,
        endOffset: loc.start + newText.length,
        source: 'textarea',
    };
    const meta = $('ac-quote-meta');
    const quote = $('ac-quote-text');
    if (meta) meta.textContent = `${state.activeFilePath} · 第 ${loc.start}–${loc.start + newText.length} 字（已替换，${newText.trim().length} 字）`;
    if (quote) quote.textContent = newText;

    const agentName = state.acAgents.find(a => a.id === state.acAgentId)?.name || '惊鸿';
    const remarkEl = $('edit-remark-input');
    if (remarkEl && !remarkEl.value.trim()) {
        remarkEl.value = `与${agentName}划词协作修订：${state.activeFilePath}`;
    }

    if (!autoSave && state.editorMode === 'preview') {
        setEditorMode('split');
    } else {
        renderEditorPreview();
    }

    requestAnimationFrame(() => {
        if (state.editorMode !== 'preview') {
            ta.focus();
            ta.setSelectionRange(loc.start, loc.start + newText.length);
        }
    });

    if (autoSave) {
        await saveCurrentFile();
    } else {
        toast('已将修改稿填入编辑框对比（满意后点击底部“保存并记录修改”）');
    }
}

function appendSuggestionToFile(text) {
    if (state.fileReadonly) return toast('历史快照不可修改', 'error');
    if (!text) return;
    const sep = state.currentContent.endsWith('\n') ? '\n' : '\n\n';
    const updated = `${state.currentContent}${sep}${text}`;
    state.currentContent = updated;
    state.fileDirty = true;
    $('markdown-source').value = updated;
    $('file-dirty-badge').hidden = false;
    $('save-file-btn').disabled = false;
    const agentName = state.acAgents.find(a => a.id === state.acAgentId)?.name || '惊鸿';
    if (!$('edit-remark-input').value.trim()) {
        $('edit-remark-input').value = `采纳${agentName}补充建议：${state.activeFilePath}`;
    }
    if (state.editorMode === 'preview') setEditorMode('split');
    else renderEditorPreview();
    toast('已追加到当前文档末尾，确认后点击保存即可');
}

function updateSendButtonState(streaming) {
    state.acStreaming = streaming;
    const btn = $('ac-send-btn');
    if (!btn) return;
    btn.textContent = streaming ? '停止' : '发送';
    btn.classList.toggle('danger', streaming);
}

async function sendAgentChatMessage(overridePrompt = '') {
    if (state.acStreaming) {
        if (state.acRequestId) api.novelAgentChatCancel?.(state.acRequestId).catch(() => {});
        return;
    }
    const input = $('ac-input');
    const prompt = String(overridePrompt || input.value).trim();
    if (!prompt) return;
    if (!overridePrompt) input.value = '';

    const ctx = state.acContext;
    if (!ctx) return toast('请先选中书籍中的一段文字', 'error');

    const userMsg = { id: `u_${Date.now()}`, role: 'user', content: prompt };
    const assistantMsg = { id: `a_${Date.now() + 1}`, role: 'assistant', content: '', reasoning: '', streaming: true, error: '' };
    state.acMessages.push(userMsg, assistantMsg);

    const reqId = `nv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    state.acRequestId = reqId;
    updateSendButtonState(true);
    renderAgentChatMessages();

    if (state.acStreamUnsub) {
        state.acStreamUnsub();
        state.acStreamUnsub = null;
    }
    if (api.onNovelAgentChatStream) {
        state.acStreamUnsub = api.onNovelAgentChatStream(evt => {
            if (!evt || evt.requestId !== reqId) return;
            if (evt.type === 'reasoning') {
                assistantMsg.reasoning += String(evt.delta || '');
                renderAgentChatMessages();
            } else if (evt.type === 'chunk') {
                assistantMsg.content += String(evt.delta || '');
                renderAgentChatMessages();
            }
        });
    }

    const src = String(state.currentContent || '');
    const sOff = ctx.startOffset >= 0 ? ctx.startOffset : Math.max(0, src.indexOf(ctx.selectedText));
    const eOff = ctx.endOffset > sOff ? ctx.endOffset : (sOff + ctx.selectedText.length);
    const contextBefore = sOff > 0 ? src.slice(Math.max(0, sOff - 800), sOff) : '';
    const contextAfter = eOff >= 0 ? src.slice(eOff, eOff + 800) : '';

    const historyForApi = state.acMessages
        .slice(0, -1)
        .filter(m => !m.error && m.content)
        .map(m => ({ role: m.role, content: m.content }));

    try {
        const res = await api.novelAgentChat({
            requestId: reqId,
            agentId: state.acAgentId,
            agentName: state.acAgents.find(a => a.id === state.acAgentId)?.name,
            model: state.acModel,
            bookMeta: state.workspace?.book,
            relPath: ctx.relPath,
            selectedText: ctx.selectedText,
            contextBefore,
            contextAfter,
            readonly: ctx.readonly,
            messages: historyForApi,
        });
        if (!res?.success) {
            assistantMsg.error = res?.aborted ? '已中止本次生成。' : `请求失败：${res?.error || '未知错误'}`;
        } else if (!assistantMsg.content && res.data?.content) {
            assistantMsg.content = res.data.content;
        }
    } catch (err) {
        assistantMsg.error = `请求失败：${err?.message || err}`;
    } finally {
        assistantMsg.streaming = false;
        state.acRequestId = null;
        if (state.acStreamUnsub) {
            state.acStreamUnsub();
            state.acStreamUnsub = null;
        }
        updateSendButtonState(false);
        renderAgentChatMessages();
    }
}

// ==================== 事件绑定与初始化 ====================

function bindEvents() {
    $('minimize-btn')?.addEventListener('click', () => api?.minimizeWindow?.());
    $('maximize-btn')?.addEventListener('click', () => api?.maximizeWindow?.());
    $('close-btn')?.addEventListener('click', () => api?.closeWindow?.());
    $('shelf-ambiance-btn')?.addEventListener('click', () => {
        const idx = ALLOWED_UI_THEMES.indexOf(state.uiThemeMode);
        const nextMode = ALLOWED_UI_THEMES[(idx + 1) % ALLOWED_UI_THEMES.length];
        applyNovelUiThemeMode(nextMode);
        const tips = {
            vcp: '已切换为：跟随 VCPChat 当前主题（护眼纸面已同步开启）',
            paper: '已切换为：暖纸护眼模式（低蓝光柔和米宣纸）',
            'bamboo-night': '已切换为：竹轩幽夜模式',
        };
        toast(tips[nextMode] || '主题已切换');
    });
    $('open-vcp-themes-btn')?.addEventListener('click', () => {
        if (state.uiThemeMode !== 'vcp') applyNovelUiThemeMode('vcp');
        api?.openThemesWindow?.();
    });
    $('refresh-btn').addEventListener('click', () => {
        if (state.currentBookId) enterBookWorkspace(state.currentBookId, { keepTab: true, keepFile: true });
        else loadBooks();
    });
    $('back-shelf-btn').addEventListener('click', showBookshelfView);

    $('shelf-search').addEventListener('input', e => {
        state.shelfQuery = e.target.value;
        renderBookshelf();
    });

    $('genre-filters').addEventListener('click', e => {
        const chip = e.target.closest('.filter-chip');
        if (!chip) return;
        state.shelfGenre = chip.dataset.genre;
        document.querySelectorAll('#genre-filters .filter-chip').forEach(c => c.classList.toggle('active', c === chip));
        renderBookshelf();
    });

    $('shelf-mode-switch')?.addEventListener('click', e => {
        const chip = e.target.closest('[data-shelf-mode]');
        if (!chip) return;
        const nextMode = chip.dataset.shelfMode === 'desk' ? 'desk' : 'cabinet';
        if (state.shelfViewMode === nextMode) return;
        state.shelfViewMode = nextMode;
        try {
            localStorage.setItem(STORAGE_KEYS.shelfViewMode, nextMode);
        } catch { /* ignore */ }
        renderBookshelf();
    });

    const resetNewBookModalCover = () => {
        state.nbCoverDataUrl = null;
        if ($('nb-cover-file')) $('nb-cover-file').value = '';
        renderCoverPreviewThumb($('nb-cover-preview'), $('nb-cover-reset-btn'), null, $('nb-theme')?.value || 'xianxia');
    };
    $('open-new-book-btn').addEventListener('click', () => { resetNewBookModalCover(); openModal('modal-new-book'); });
    $('empty-new-book-btn').addEventListener('click', () => { resetNewBookModalCover(); openModal('modal-new-book'); });

    $('nb-theme')?.addEventListener('change', () => {
        if (!state.nbCoverDataUrl) renderCoverPreviewThumb($('nb-cover-preview'), $('nb-cover-reset-btn'), null, $('nb-theme').value);
    });
    $('nb-cover-upload-btn')?.addEventListener('click', () => $('nb-cover-file')?.click());
    $('nb-cover-file')?.addEventListener('change', async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const dataUrl = await readCoverImageFile(file);
            state.nbCoverDataUrl = dataUrl;
            renderCoverPreviewThumb($('nb-cover-preview'), $('nb-cover-reset-btn'), dataUrl, $('nb-theme')?.value);
        } catch (err) {
            toast(err.message, 'error');
        }
    });
    $('nb-cover-reset-btn')?.addEventListener('click', resetNewBookModalCover);

    const createSample = async () => {
        try {
            const book = await call(api.novelCreateBook({
                title: '沧海问剑',
                genre: '仙侠玄幻',
                author: '作者',
                summary: '青崖小道士拾得半截青冥残剑，于雪夜云州步入层层信息差与因果棋局之中。',
                coverTheme: 'xianxia',
                withSampleData: true,
            }));
            toast(`已创建示范藏书《${book.title}》`);
            await loadBooks();
        } catch (err) {
            toast(err.message, 'error');
        }
    };
    $('create-sample-book-btn').addEventListener('click', createSample);
    $('empty-sample-btn').addEventListener('click', createSample);

    $('form-new-book').addEventListener('submit', async e => {
        e.preventDefault();
        try {
            const book = await call(api.novelCreateBook({
                title: $('nb-title').value.trim(),
                genre: $('nb-genre').value,
                coverTheme: $('nb-theme').value,
                coverDataUrl: state.nbCoverDataUrl || undefined,
                author: $('nb-author').value.trim() || '作者',
                summary: $('nb-summary').value.trim(),
                withSampleData: false,
            }));
            state.nbCoverDataUrl = null;
            closeAllModals();
            e.target.reset();
            toast(`已创建《${book.title}》标准仓库`);
            await loadBooks();
            await enterBookWorkspace(book.id);
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    // 仓库导航与编辑器
    $('workspace-nav').addEventListener('click', e => {
        const pill = e.target.closest('.nav-pill');
        if (pill) switchSubview(pill.dataset.subview);
    });

    $('toggle-sidebar-btn')?.addEventListener('click', () => setSidebarCollapsed(!state.sidebarCollapsed));
    $('expand-sidebar-btn')?.addEventListener('click', () => setSidebarCollapsed(false));

    $('outline-search').addEventListener('input', e => {
        state.outlineQuery = e.target.value;
        syncSearchModeUI();
        if (state.outlineSearchMode === 'content') scheduleContentSearch(false);
        else renderOutlineTree();
    });
    $('outline-search').addEventListener('keydown', e => {
        if (e.key === 'Enter' && state.outlineSearchMode === 'content') {
            e.preventDefault();
            scheduleContentSearch(true);
        }
    });
    $('outline-search-clear')?.addEventListener('click', () => {
        state.outlineQuery = '';
        state.contentSearchResult = null;
        $('outline-search').value = '';
        syncSearchModeUI();
        renderOutlineTree();
        $('outline-search').focus();
    });
    $('outline-search-mode')?.addEventListener('click', () => {
        state.outlineSearchMode = state.outlineSearchMode === 'outline' ? 'content' : 'outline';
        syncSearchModeUI();
        if (state.outlineSearchMode === 'content' && state.outlineQuery.trim()) {
            scheduleContentSearch(true);
        } else {
            renderOutlineTree();
        }
    });
    $('outline-collapse-all-btn')?.addEventListener('click', collapseAllOutline);
    $('outline-expand-all-btn')?.addEventListener('click', expandAllOutline);

    $('font-size-dec-btn')?.addEventListener('click', () => stepReaderFontSize(-FONT_SIZE_STEP));
    $('font-size-inc-btn')?.addEventListener('click', () => stepReaderFontSize(FONT_SIZE_STEP));
    $('font-size-label')?.addEventListener('click', () => {
        applyReaderFontSize(FONT_SIZE_DEFAULT);
        toast(`已恢复默认舒适字号 ${FONT_SIZE_DEFAULT}px`);
    });
    document.querySelectorAll('.mode-btn[data-editor-mode]').forEach(btn => {
        btn.addEventListener('click', () => setEditorMode(btn.dataset.editorMode));
    });
    $('toggle-inline-edit-btn')?.addEventListener('click', () => {
        state.inlineReadEditMode = !state.inlineReadEditMode;
        try {
            localStorage.setItem(STORAGE_KEYS.inlineReadEditMode, state.inlineReadEditMode ? '1' : '0');
        } catch { /* ignore */ }
        applyInlineReadEditMode();
        toast(state.inlineReadEditMode ? '已开启阅读直改：单击任意段落即可原地改字' : '已切回常规阅读（双击或点浮标仍可改字）');
    });
    $('toggle-bamboo-reader-btn')?.addEventListener('click', () => {
        state.bambooReaderMode = !state.bambooReaderMode;
        try {
            localStorage.setItem(STORAGE_KEYS.bambooReaderMode, state.bambooReaderMode ? '1' : '0');
        } catch { /* ignore */ }
        applyBambooReaderMode();
    });
    $('markdown-preview')?.addEventListener('wheel', e => {
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            stepReaderFontSize(e.deltaY < 0 ? FONT_SIZE_STEP : -FONT_SIZE_STEP);
            return;
        }
        if (!state.bambooReaderMode) return;
        const preview = $('markdown-preview');
        if (!preview || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        e.preventDefault();
        preview.scrollLeft -= e.deltaY;
    }, { passive: false });
    $('markdown-source')?.addEventListener('wheel', e => {
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            stepReaderFontSize(e.deltaY < 0 ? FONT_SIZE_STEP : -FONT_SIZE_STEP);
        }
    }, { passive: false });

    // 阅读模式下悬浮识别段标、双击或点击段落在原地改字
    const previewEl = $('markdown-preview');
    const chipEl = $('preview-block-edit-chip');
    previewEl?.addEventListener('mousemove', e => {
        if (e.target.closest('.inline-block-editor-wrap') || state.fileReadonly || /\.json$/i.test(state.activeFilePath || '')) {
            return hidePreviewBlockEditChip();
        }
        const block = e.target.closest('.editable-md-block');
        if (!block || !previewEl.contains(block)) return hidePreviewBlockEditChip();
        const r = block.getBoundingClientRect();
        const pv = previewEl.getBoundingClientRect();
        if (r.bottom < pv.top || r.top > pv.bottom) return hidePreviewBlockEditChip();
        chipEl.dataset.targetStart = block.dataset.mdStart || '';
        chipEl.dataset.targetEnd = block.dataset.mdEnd || '';
        chipEl.hidden = false;
        const left = state.bambooReaderMode
            ? Math.max(pv.left + 8, Math.min(pv.right - 74, r.left))
            : Math.max(pv.left + 8, Math.min(pv.right - 74, r.right - 72));
        const top = Math.max(pv.top + 6, Math.min(pv.bottom - 28, r.top - 2));
        chipEl.style.left = `${Math.round(left)}px`;
        chipEl.style.top = `${Math.round(top)}px`;
    });
    previewEl?.addEventListener('mouseleave', e => {
        if (e.relatedTarget === chipEl || e.relatedTarget?.closest?.('#preview-block-edit-chip')) return;
        hidePreviewBlockEditChip();
    });
    chipEl?.addEventListener('click', () => {
        const tStart = chipEl.dataset.targetStart;
        if (!tStart) return;
        const block = Array.from(previewEl.querySelectorAll('.editable-md-block'))
            .find(el => el.dataset.mdStart === tStart);
        if (block) openInlineBlockEditor(block);
    });
    previewEl?.addEventListener('click', e => {
        if (e.target.closest('.inline-block-editor-wrap, .preview-append-bar, a, button')) return;
        const sel = window.getSelection?.()?.toString?.() || '';
        if (sel.trim().length > 0) return;
        const block = e.target.closest('.editable-md-block');
        if (state.inlineReadEditMode && block) {
            openInlineBlockEditor(block);
            return;
        }
        if (state.activeInlineBlock && !block) {
            closeInlineBlockEditor({ commit: true });
        }
    });
    previewEl?.addEventListener('dblclick', e => {
        if (e.target.closest('.inline-block-editor-wrap, .preview-append-bar, a, button')) return;
        const block = e.target.closest('.editable-md-block');
        if (block) openInlineBlockEditor(block);
    });

    $('markdown-source').addEventListener('input', e => {
        state.currentContent = e.target.value;
        state.fileDirty = state.currentContent !== state.savedContent;
        $('file-dirty-badge').hidden = !state.fileDirty;
        $('save-file-btn').disabled = !state.fileDirty || state.fileReadonly;
        updateDocumentWordCountUI();
        if (state.editorMode === 'split') renderEditorPreview();
        hideSelectionActionBar();
    });
    $('markdown-source').addEventListener('keydown', async e => {
        if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
            e.preventDefault();
            if (state.fileDirty && !state.fileReadonly) await saveCurrentFile();
        }
    });

    // 阅读区 & 源码区划词捕捉
    $('markdown-preview').addEventListener('mouseup', e => {
        if (e.target.closest('.inline-block-editor-wrap')) return;
        requestAnimationFrame(() => {
            const ctx = getPreviewSelectionContext();
            if (ctx) showSelectionActionBar(ctx);
            else hideSelectionActionBar();
        });
    });

    const handleSourceSelect = e => {
        const pos = e && typeof e.clientX === 'number' ? { x: e.clientX, y: e.clientY } : null;
        requestAnimationFrame(() => {
            const ctx = getSourceSelectionContext(pos);
            if (ctx) showSelectionActionBar(ctx);
            else hideSelectionActionBar();
        });
    };
    $('markdown-source').addEventListener('mouseup', handleSourceSelect);
    $('markdown-source').addEventListener('keyup', handleSourceSelect);

    document.addEventListener('mousedown', e => {
        if (!e.target.closest('#selection-action-bar, #markdown-preview, #markdown-source')) {
            hideSelectionActionBar();
        }
        if (state.activeInlineBlock
            && !e.target.closest('.inline-block-editor-wrap, #preview-block-edit-chip, #save-file-btn, #markdown-preview')) {
            closeInlineBlockEditor({ commit: true });
        }
        if (!$('inline-selection-editor')?.hidden
            && !e.target.closest('#inline-selection-editor, #sel-inline-edit-btn')) {
            hideInlineSelectionEditor();
        }
    });

    $('sel-inline-edit-btn')?.addEventListener('click', () => openInlineSelectionEditor(state.pendingSelection));
    $('ise-close-btn')?.addEventListener('click', hideInlineSelectionEditor);
    $('ise-cancel-btn')?.addEventListener('click', hideInlineSelectionEditor);
    $('ise-apply-btn')?.addEventListener('click', () => commitInlineSelectionEdit(false));
    $('ise-save-btn')?.addEventListener('click', () => commitInlineSelectionEdit(true));
    $('ise-input')?.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            e.preventDefault();
            hideInlineSelectionEditor();
        } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            commitInlineSelectionEdit(false);
        } else if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
            e.preventDefault();
            commitInlineSelectionEdit(true);
        }
    });
    $('sel-open-chat-btn').addEventListener('click', () => openAgentChatPopover(state.pendingSelection));
    document.querySelectorAll('#selection-action-bar [data-quick-ask]').forEach(btn => {
        btn.addEventListener('click', () => {
            const kind = btn.dataset.quickAsk;
            const prompts = {
                polish: '请保持原文剧情、伏笔和人称，帮我润色这段文字的文笔与画面呼吸感，给出可直接替换的 <revise> 版本。',
                expand: '请结合前后文语境扩写这一段的动作神态或环境渲染，保留原有信息并增强代入感，给出 <revise> 替换稿。',
                continuity: '请检查这一段在时间线、道具得失和人物设定逻辑上是否有矛盾或吃书隐患；如有请给修改建议与 <revise> 修订稿。',
            };
            openAgentChatPopover(state.pendingSelection, prompts[kind] || '');
        });
    });

    // Agent 改稿悬浮小窗事件与拖拽
    $('ac-agent-select').addEventListener('change', e => {
        state.acAgentId = e.target.value;
        const found = state.acAgents.find(a => a.id === state.acAgentId);
        if (found?.model) {
            state.acModel = found.model;
            if (!state.acModels.some(m => m.id === state.acModel)) {
                $('ac-model-select').insertAdjacentHTML('afterbegin', `<option value="${escapeHtml(state.acModel)}">${escapeHtml(state.acModel)}</option>`);
            }
            $('ac-model-select').value = state.acModel;
        }
        updateAgentAvatarDisplay();
        if (!state.acMessages.length) renderAgentChatMessages();
    });
    $('ac-model-select').addEventListener('change', e => {
        state.acModel = e.target.value;
    });
    $('ac-dock-btn').addEventListener('click', () => {
        const pop = $('agent-chat-popover');
        state.acDocked = !state.acDocked;
        pop.classList.toggle('docked', state.acDocked);
        if (state.acDocked) {
            pop.style.left = '';
            pop.style.top = '';
            pop.style.right = '';
            pop.style.bottom = '';
        }
        $('ac-dock-btn').title = state.acDocked ? '切换回自由悬浮窗口' : '停靠至右侧并排分栏';
    });
    $('ac-clear-btn').addEventListener('click', () => {
        if (state.acStreaming && state.acRequestId) api.novelAgentChatCancel?.(state.acRequestId).catch(() => {});
        state.acMessages = [];
        renderAgentChatMessages();
    });
    $('ac-close-btn').addEventListener('click', () => {
        if (state.acStreaming && state.acRequestId) api.novelAgentChatCancel?.(state.acRequestId).catch(() => {});
        $('agent-chat-popover').hidden = true;
    });
    $('ac-toggle-quote-btn').addEventListener('click', () => {
        const card = $('agent-chat-popover').querySelector('.ac-quote-card');
        if (!card) return;
        const collapsed = card.classList.toggle('collapsed');
        $('ac-toggle-quote-btn').textContent = collapsed ? '展开' : '收起';
    });
    $('ac-rebind-sel-btn').addEventListener('click', () => {
        const latest = getSourceSelectionContext() || getPreviewSelectionContext() || state.pendingSelection;
        if (!latest) return toast('请先在文章里选出一段新文字后再点更新', 'error');
        bindContextFromSelection(latest);
        toast('已将选中片段更新为最新选区');
    });
    document.querySelectorAll('#agent-chat-popover [data-ac-prompt]').forEach(btn => {
        btn.addEventListener('click', () => sendAgentChatMessage(btn.dataset.acPrompt));
    });
    $('ac-send-btn').addEventListener('click', () => sendAgentChatMessage());
    $('ac-input').addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendAgentChatMessage();
        }
    });

    // 自由悬浮时拖拽移动小窗位置
    const popEl = $('agent-chat-popover');
    const dragHandle = $('ac-drag-handle');
    let popDragging = false;
    let popOffX = 0;
    let popOffY = 0;
    dragHandle.addEventListener('mousedown', e => {
        if (state.acDocked || e.target.closest('select, button')) return;
        popDragging = true;
        const rect = popEl.getBoundingClientRect();
        popOffX = e.clientX - rect.left;
        popOffY = e.clientY - rect.top;
        popEl.style.right = 'auto';
        popEl.style.bottom = 'auto';
        popEl.style.left = `${rect.left}px`;
        popEl.style.top = `${rect.top}px`;
    });
    window.addEventListener('mousemove', e => {
        if (!popDragging) return;
        const maxLeft = Math.max(8, window.innerWidth - popEl.offsetWidth - 8);
        const maxTop = Math.max(52, window.innerHeight - popEl.offsetHeight - 8);
        popEl.style.left = `${Math.max(8, Math.min(maxLeft, e.clientX - popOffX))}px`;
        popEl.style.top = `${Math.max(52, Math.min(maxTop, e.clientY - popOffY))}px`;
    });
    window.addEventListener('mouseup', () => { popDragging = false; });

    $('save-file-btn').addEventListener('click', saveCurrentFile);

    $('quick-new-char-btn').addEventListener('click', () => openModal('modal-new-char'));
    $('quick-new-chap-btn').addEventListener('click', () => openModal('modal-new-chap'));
    $('edit-book-meta-btn').addEventListener('click', () => {
        const b = state.workspace?.book;
        if (!b) return;
        $('em-genre').value = b.genre || '';
        $('em-status').value = b.status || '';
        $('em-theme').value = b.coverTheme || 'xianxia';
        $('em-summary').value = b.summary || '';
        state.emCoverMode = 'keep';
        state.emCoverDataUrl = null;
        if ($('em-cover-file')) $('em-cover-file').value = '';
        renderCoverPreviewThumb($('em-cover-preview'), $('em-cover-reset-btn'), b.coverImageUrl || null, b.coverTheme || 'xianxia');
        openModal('modal-edit-meta');
    });

    $('em-theme')?.addEventListener('change', () => {
        const b = state.workspace?.book;
        const activeSrc = state.emCoverMode === 'upload'
            ? state.emCoverDataUrl
            : (state.emCoverMode === 'reset' ? null : b?.coverImageUrl);
        if (!activeSrc) {
            renderCoverPreviewThumb($('em-cover-preview'), $('em-cover-reset-btn'), null, $('em-theme').value);
        }
    });
    $('em-cover-upload-btn')?.addEventListener('click', () => $('em-cover-file')?.click());
    $('em-cover-file')?.addEventListener('change', async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const dataUrl = await readCoverImageFile(file);
            state.emCoverMode = 'upload';
            state.emCoverDataUrl = dataUrl;
            renderCoverPreviewThumb($('em-cover-preview'), $('em-cover-reset-btn'), dataUrl, $('em-theme')?.value);
        } catch (err) {
            toast(err.message, 'error');
        }
    });
    $('em-cover-reset-btn')?.addEventListener('click', () => {
        state.emCoverMode = 'reset';
        state.emCoverDataUrl = null;
        if ($('em-cover-file')) $('em-cover-file').value = '';
        renderCoverPreviewThumb($('em-cover-preview'), $('em-cover-reset-btn'), null, $('em-theme')?.value || 'xianxia');
    });

    $('form-new-char').addEventListener('submit', async e => {
        e.preventDefault();
        try {
            const res = await call(api.novelCreateCharacter(state.currentBookId, {
                name: $('nc-name').value.trim(),
                role: $('nc-role').value.trim(),
                faction: $('nc-faction').value.trim(),
                summary: $('nc-summary').value.trim(),
            }));
            closeAllModals();
            e.target.reset();
            toast('已创建角色档案（含物品功法得失账本）');
            await enterBookWorkspace(state.currentBookId, { keepTab: true, keepFile: true });
            await openWorkspaceFile(res.relPath);
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    $('form-new-chap').addEventListener('submit', async e => {
        e.preventDefault();
        const noVal = parseInt($('nch-no').value, 10);
        const volume = $('nch-volume')?.value.trim() || '';
        try {
            const res = await call(api.novelCreateChapter(state.currentBookId, {
                title: $('nch-title').value.trim(),
                volume: volume || undefined,
                chapterNo: Number.isFinite(noVal) && noVal > 0 ? noVal : undefined,
            }));
            closeAllModals();
            e.target.reset();
            toast(`已创建章节 ${res.relPath}`);
            await enterBookWorkspace(state.currentBookId, { keepTab: true, keepFile: true });
            await openWorkspaceFile(res.relPath);
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    $('form-edit-meta').addEventListener('submit', async e => {
        e.preventDefault();
        try {
            await call(api.novelUpdateBookMeta(state.currentBookId, {
                genre: $('em-genre').value.trim(),
                status: $('em-status').value.trim(),
                coverTheme: $('em-theme').value,
                summary: $('em-summary').value.trim(),
            }));
            if (state.emCoverMode === 'upload' && state.emCoverDataUrl) {
                await call(api.novelSetBookCover(state.currentBookId, { coverDataUrl: state.emCoverDataUrl }));
            } else if (state.emCoverMode === 'reset') {
                await call(api.novelSetBookCover(state.currentBookId, { resetDefault: true }));
            }
            state.emCoverMode = 'keep';
            state.emCoverDataUrl = null;
            closeAllModals();
            toast('封面与典籍元信息已更新');
            await enterBookWorkspace(state.currentBookId, { keepTab: true, keepFile: true });
            await loadBooks();
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    // 时间线工具栏与拖拽缩放
    $('tl-branch-filter').addEventListener('change', e => {
        state.tlBranchFilter = e.target.value;
        renderTimelineView();
    });
    $('tl-char-filter').addEventListener('change', e => {
        state.tlCharFilter = e.target.value;
        renderTimelineView();
    });
    $('tl-major-only').addEventListener('change', e => {
        state.tlMajorOnly = e.target.checked;
        renderTimelineView();
    });
    $('tl-add-root-btn').addEventListener('click', () => addChildTimelineNode(null, state.timeline?.branches?.[0]?.id));
    $('tl-add-branch-btn').addEventListener('click', () => openModal('modal-new-branch'));
    $('tl-undo-btn')?.addEventListener('click', undoTimelineChange);
    $('tl-save-btn').addEventListener('click', saveTimelineToDisk);
    $('tl-drawer-close').addEventListener('click', () => {
        $('tl-drawer').hidden = true;
        syncTimelineSelectionUI(null);
    });

    const viewport = $('tl-viewport');
    const nodesContainer = $('tl-nodes');
    const edgesContainer = $('tl-edges');

    $('tl-zoom-in').addEventListener('click', () => {
        if (!viewport) return;
        const baseS = state.tlAnimRaf ? state.tlTargetScale : state.tlScale;
        zoomTimelineAroundPoint(baseS * 1.24, viewport.clientWidth / 2, viewport.clientHeight / 2);
    });
    $('tl-zoom-out').addEventListener('click', () => {
        if (!viewport) return;
        const baseS = state.tlAnimRaf ? state.tlTargetScale : state.tlScale;
        zoomTimelineAroundPoint(baseS / 1.24, viewport.clientWidth / 2, viewport.clientHeight / 2);
    });
    $('tl-fit-all-btn')?.addEventListener('click', () => fitAllTimelineView({ animate: true }));
    $('tl-fit-btn').addEventListener('click', () => animateTimelineTo(1, 48, 64));
    $('tl-relayout-btn')?.addEventListener('click', relayoutTimelineNodes);
    $('tl-empty-add-btn')?.addEventListener('click', () => addChildTimelineNode(null, state.timeline?.branches?.[0]?.id));
    $('tl-empty-reset-btn')?.addEventListener('click', () => {
        state.tlBranchFilter = 'all';
        state.tlCharFilter = 'all';
        state.tlMajorOnly = false;
        if ($('tl-major-only')) $('tl-major-only').checked = false;
        renderTimelineView();
    });

    // 卡片与连线的统一事件委托，大幅减少 DOM 监听器并确保点击/悬停 O(1) 秒响应
    let hoveredCardId = null;
    nodesContainer?.addEventListener('mouseover', e => {
        if (viewport?.classList.contains('tl-interacting')) return;
        const card = e.target.closest?.('.tl-node');
        const nextId = card?.dataset?.nodeId || null;
        if (nextId === hoveredCardId) return;
        hoveredCardId = nextId;
        if (hoveredCardId) syncTimelineEdgeHighlight(hoveredCardId);
    });
    nodesContainer?.addEventListener('mouseout', e => {
        if (!hoveredCardId) return;
        const toCard = e.relatedTarget?.closest?.('.tl-node');
        if (toCard?.dataset?.nodeId === hoveredCardId) return;
        hoveredCardId = null;
        syncTimelineEdgeHighlight();
    });
    nodesContainer?.addEventListener('click', e => {
        if (state.tlSuppressClickUntil && Date.now() < state.tlSuppressClickUntil) return;
        const card = e.target.closest?.('.tl-node');
        if (!card) return;
        const nodeId = card.dataset.nodeId;
        const node = state.timeline?.nodes?.find(n => n.id === nodeId);
        if (!node) return;
        const actionBtn = e.target.closest('[data-tl-action]');
        if (actionBtn) {
            e.stopPropagation();
            if (actionBtn.dataset.tlAction === 'extend') addChildTimelineNode(node.id, node.branchId);
            else if (actionBtn.dataset.tlAction === 'fork') forkTimelineNode(node.id);
            else if (actionBtn.dataset.tlAction === 'delete') deleteTimelineNode(node.id);
            return;
        }
        openTimelineDrawer(node.id);
    });

    let hoveredEdgeGroup = null;
    edgesContainer?.addEventListener('mouseover', e => {
        if (viewport?.classList.contains('tl-interacting')) return;
        const g = e.target.closest?.('.tl-edge-group');
        if (g === hoveredEdgeGroup) return;
        hoveredEdgeGroup = g || null;
        syncTimelineEdgeHighlight(null, hoveredEdgeGroup);
    });
    edgesContainer?.addEventListener('mouseout', e => {
        if (!hoveredEdgeGroup) return;
        const toG = e.relatedTarget?.closest?.('.tl-edge-group');
        if (toG === hoveredEdgeGroup) return;
        hoveredEdgeGroup = null;
        syncTimelineEdgeHighlight();
    });

    let panning = false;
    let startX = 0;
    let startY = 0;
    let panRafId = 0;
    let lastPanAt = 0;
    let pendingPanX = 0;
    let pendingPanY = 0;
    let draggingNode = null;
    let dragRafId = 0;
    let lastDragAt = 0;

    const flushDragFrame = () => {
        dragRafId = 0;
        lastDragAt = performance.now();
        if (!draggingNode || !draggingNode.active) return;
        const nextX = draggingNode.pendingX;
        const nextY = draggingNode.pendingY;
        if (nextX === draggingNode.lastX && nextY === draggingNode.lastY) return;
        const pos = state.tlNodePositions?.get(draggingNode.nodeId);
        const prevBox = pos
            ? { id: draggingNode.nodeId, x: pos.x, y: pos.y, width: pos.width, height: pos.height }
            : null;
        draggingNode.lastX = nextX;
        draggingNode.lastY = nextY;
        if (pos) {
            pos.x = nextX;
            pos.y = nextY;
        }
        draggingNode.nodeObj.x = nextX;
        draggingNode.nodeObj.y = nextY;
        const dx = nextX - draggingNode.origX;
        const dy = nextY - draggingNode.origY;
        draggingNode.cardEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.02)`;
        updateTimelineEdgesFast(draggingNode.nodeId, prevBox);
    };

    viewport.addEventListener('mousedown', e => {
        if (e.button !== 0) return;
        const nodeCard = e.target.closest('.tl-node');
        if (nodeCard && !e.target.closest('[data-tl-action]')) {
            const nodeId = nodeCard.dataset.nodeId;
            const pos = state.tlNodePositions?.get(nodeId);
            const nodeObj = state.timeline?.nodes?.find(n => n.id === nodeId);
            if (pos && nodeObj) {
                draggingNode = {
                    nodeId,
                    nodeObj,
                    cardEl: nodeCard,
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    origX: pos.x,
                    origY: pos.y,
                    lastX: pos.x,
                    lastY: pos.y,
                    pendingX: pos.x,
                    pendingY: pos.y,
                    active: false,
                };
            }
            return;
        }
        if (e.target.closest('.tl-node, .tl-legend, .tl-empty-state')) return;
        stopTimelineAnim();
        panning = true;
        lastPanAt = 0;
        pendingPanX = state.tlPanX;
        pendingPanY = state.tlPanY;
        startX = e.clientX - state.tlPanX;
        startY = e.clientY - state.tlPanY;
        viewport.classList.add('panning', 'tl-interacting');
    });

    window.addEventListener('mousemove', e => {
        if (draggingNode) {
            const dxPx = e.clientX - draggingNode.startClientX;
            const dyPx = e.clientY - draggingNode.startClientY;
            if (!draggingNode.active && Math.hypot(dxPx, dyPx) > 4) {
                stopTimelineAnim();
                draggingNode.active = true;
                lastDragAt = 0;
                pushTimelineUndoSnapshot();
                draggingNode.cardEl.classList.add('dragging');
                viewport.classList.add('tl-interacting');
            }
            if (draggingNode.active) {
                const scale = state.tlScale || 1;
                draggingNode.pendingX = Math.max(16, Math.round(draggingNode.origX + dxPx / scale));
                draggingNode.pendingY = Math.max(16, Math.round(draggingNode.origY + dyPx / scale));
                if (performance.now() - lastDragAt >= 12) {
                    if (dragRafId) {
                        cancelAnimationFrame(dragRafId);
                        dragRafId = 0;
                    }
                    flushDragFrame();
                } else if (!dragRafId) {
                    dragRafId = requestAnimationFrame(flushDragFrame);
                }
            }
            return;
        }
        if (!panning) return;
        pendingPanX = e.clientX - startX;
        pendingPanY = e.clientY - startY;
        if (performance.now() - lastPanAt >= 12) {
            if (panRafId) {
                cancelAnimationFrame(panRafId);
                panRafId = 0;
            }
            lastPanAt = performance.now();
            setTimelineViewImmediate(state.tlScale, pendingPanX, pendingPanY);
        } else if (!panRafId) {
            panRafId = requestAnimationFrame(() => {
                panRafId = 0;
                if (!panning) return;
                lastPanAt = performance.now();
                setTimelineViewImmediate(state.tlScale, pendingPanX, pendingPanY);
            });
        }
    });

    window.addEventListener('mouseup', () => {
        if (draggingNode) {
            if (dragRafId) {
                cancelAnimationFrame(dragRafId);
                dragRafId = 0;
            }
            if (draggingNode.active) {
                flushDragFrame();
                const finalX = draggingNode.lastX;
                const finalY = draggingNode.lastY;
                draggingNode.cardEl.style.transform = '';
                draggingNode.cardEl.style.left = `${finalX}px`;
                draggingNode.cardEl.style.top = `${finalY}px`;
                draggingNode.cardEl.classList.remove('dragging');
                viewport.classList.remove('tl-interacting');
                state.tlDirty = true;
                state.tlSuppressClickUntil = Date.now() + 140;
                updateTimelineToolbarState();
            }
            draggingNode = null;
        }
        if (!panning) return;
        if (panRafId) {
            cancelAnimationFrame(panRafId);
            panRafId = 0;
        }
        setTimelineViewImmediate(state.tlScale, pendingPanX, pendingPanY);
        panning = false;
        viewport.classList.remove('panning', 'tl-interacting');
    });

    viewport.addEventListener('wheel', e => {
        e.preventDefault();
        markTimelineInteracting(150);
        const normX = e.deltaMode === 1 ? e.deltaX * 28 : (e.deltaMode === 2 ? e.deltaX * 240 : e.deltaX);
        const normY = e.deltaMode === 1 ? e.deltaY * 28 : (e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY);

        if (e.shiftKey) {
            setTimelineViewImmediate(state.tlScale, state.tlPanX - (normY || normX), state.tlPanY);
            return;
        }

        // 触控板双指横向/斜向滑动直接跟手漫游画布
        if (!e.ctrlKey && Math.abs(normX) > 2) {
            setTimelineViewImmediate(state.tlScale, state.tlPanX - normX, state.tlPanY - normY);
            return;
        }

        // 以当前鼠标光标为锚点的零延迟指数连续缩放
        const rect = viewport.getBoundingClientRect();
        const anchorX = e.clientX - rect.left;
        const anchorY = e.clientY - rect.top;
        const sensitivity = e.ctrlKey ? 0.0085 : 0.0018;
        const nextScale = state.tlScale * Math.exp(-normY * sensitivity);
        zoomTimelineAroundPoint(nextScale, anchorX, anchorY, { immediate: true });
    }, { passive: false });

    $('tl-node-form').addEventListener('submit', e => {
        e.preventDefault();
        const node = state.timeline?.nodes.find(n => n.id === state.tlSelectedId);
        if (!node) return;
        pushTimelineUndoSnapshot();
        node.title = $('tln-title').value.trim() || '未命名事件';
        node.timeLabel = $('tln-time').value.trim() || '时间待定';
        node.location = $('tln-location').value.trim();
        node.branchId = $('tln-branch').value;
        node.chapterRef = $('tln-chapter').value.trim();
        node.parentId = $('tln-parent').value || null;
        node.mergeToId = $('tln-merge').value || null;
        node.isMajor = $('tln-major').checked;
        node.characters = $('tln-chars').value.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
        node.cause = $('tln-cause').value.trim();
        node.description = $('tln-desc').value.trim();
        node.outcome = $('tln-outcome').value.trim();
        state.tlDirty = true;
        renderTimelineView();
        toast('已更新画布节点（记得点击右上角“保存时间线”落盘）');
    });

    $('tln-extend-btn').addEventListener('click', () => {
        if (state.tlSelectedId) addChildTimelineNode(state.tlSelectedId, $('tln-branch').value);
    });
    $('tln-fork-btn').addEventListener('click', () => {
        if (state.tlSelectedId) forkTimelineNode(state.tlSelectedId);
    });
    $('tln-delete-btn')?.addEventListener('click', () => {
        if (state.tlSelectedId) deleteTimelineNode(state.tlSelectedId);
    });

    $('form-new-branch').addEventListener('submit', e => {
        e.preventDefault();
        if (!state.timeline) return;
        const name = $('nbr-name').value.trim();
        if (!name) return;
        pushTimelineUndoSnapshot();
        const id = `branch-${Date.now()}`;
        state.timeline.branches.push({
            id,
            name,
            type: $('nbr-type').value,
            color: $('nbr-color').value || '#6cd4ff',
        });
        state.tlDirty = true;
        closeAllModals();
        e.target.reset();
        renderTimelineView();
        toast(`已新增分支「${name}」`);
    });

    // 修改记录面板
    $('copy-prompt-for-agent-btn').addEventListener('click', copyAgentSyncPrompt);
    $('mark-all-synced-btn').addEventListener('click', async () => {
        const pendingIds = (state.workspace?.editLogs || []).filter(l => l.status === 'pending').map(l => l.id);
        if (!pendingIds.length) return toast('当前没有待整理的记录');
        try {
            const updated = await call(api.novelMarkEditLogs(state.currentBookId, pendingIds, true, '批量确认已同步'));
            state.workspace.editLogs = updated;
            updatePendingBadge(updated);
            renderEditLogs();
            toast('已全部标为已整理');
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    // 全局弹窗关闭 & Escape
    document.querySelectorAll('[data-close-modal]').forEach(btn => {
        btn.addEventListener('click', closeAllModals);
    });
    document.querySelectorAll('.modal-backdrop').forEach(bg => {
        bg.addEventListener('click', e => { if (e.target === bg) closeAllModals(); });
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            closeAllModals();
            return;
        }
        if ((e.ctrlKey || e.metaKey) && state.currentBookId && state.activeSubview === 'files') {
            if (e.key === '=' || e.key === '+') {
                e.preventDefault();
                stepReaderFontSize(FONT_SIZE_STEP, { announce: true });
            } else if (e.key === '-' || e.key === '_') {
                e.preventDefault();
                stepReaderFontSize(-FONT_SIZE_STEP, { announce: true });
            } else if (e.key === '0') {
                e.preventDefault();
                applyReaderFontSize(FONT_SIZE_DEFAULT);
                toast(`已恢复默认字号 ${FONT_SIZE_DEFAULT}px`);
            }
        }
    });

    // 窗口重新可见/获焦时无冲突轻量刷新（方便同步惊鸿刚刚的写入）
    let lastRefresh = 0;
    const silentRefresh = () => {
        if (Date.now() - lastRefresh < 1800) return;
        if (state.fileDirty || state.tlDirty) return;
        if (state.activeSubview === 'timeline' && state.currentBookId && state.timeline) return;
        lastRefresh = Date.now();
        if (state.currentBookId) enterBookWorkspace(state.currentBookId, { keepTab: true, keepFile: true }).catch(() => {});
        else loadBooks().catch(() => {});
    };
    window.addEventListener('focus', silentRefresh);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') silentRefresh();
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    if (!api?.novelListBooks) {
        document.body.innerHTML = '<p style="padding:24px">当前窗口未挂载小说书库 API，请从 VChat 托盘或侧栏应用打开。</p>';
        return;
    }
    applyReaderFontSize(state.readerFontSize, { persist: false });
    let themeReceived = false;
    try {
        api.onThemeUpdated?.(theme => {
            themeReceived = true;
            applyTheme(theme);
        });
        api.onThemeStylesheetUpdated?.(revision => reloadVcpThemeStylesheet(revision));
        const liveTheme = await api.getCurrentTheme?.();
        if (!themeReceived && (liveTheme === 'light' || liveTheme === 'dark')) {
            applyTheme(liveTheme);
        } else {
            const settings = await api.loadSettings?.();
            if (!themeReceived && (settings?.currentThemeMode === 'light' || settings?.currentThemeMode === 'dark')) {
                applyTheme(settings.currentThemeMode);
            }
        }
    } catch (_e) { /* ignore */ }
    if ($('open-vcp-themes-btn') && typeof api.openThemesWindow === 'function') {
        $('open-vcp-themes-btn').hidden = false;
    }
    initAmbiance();

    bindEvents();
    try {
        await loadBooks();
    } catch (err) {
        toast(`加载书库失败：${err.message}`, 'error');
    }
    api.windowReady?.('novel');
});
