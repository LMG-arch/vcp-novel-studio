// modules/services/novelLibraryService.js
// 小说书库本地仓库管理服务：负责 D:\小说 下分书目录的读写、角色档案与分支时间线维护、修改记录队列与快照备份。
// 安全边界：所有操作严格限定在受控根目录内，严禁物理删除任何文件或目录。
'use strict';

const fs = require('fs-extra');
const path = require('path');

const DEFAULT_NOVEL_ROOT = 'D:\\小说';
const EDIT_MARKER_START = '<!-- 惊鸿修订备注区（导出发布时可按此标记一键整块剥离） -->';
const USER_EDIT_LOG_FILE = '11_用户修改记录.md';
const TIMELINE_DATA_FILE = '03_时间线数据.json';
const TIMELINE_MD_FILE = '03_时间线.md';

const COVER_THEMES = Object.freeze({
    xianxia: { name: '翠微竹青', spine: '#2d4a44', coverFrom: '#385b54', coverTo: '#1c312d', accent: '#d3bd8e', text: '#f5efe2' },
    scifi: { name: '天缥苍靛', spine: '#24364a', coverFrom: '#2f4760', coverTo: '#172534', accent: '#b7c9d8', text: '#f0f4f8' },
    history: { name: '沉檀朱墨', spine: '#4b2b29', coverFrom: '#603835', coverTo: '#2d1917', accent: '#d9c29c', text: '#f8f1e6' },
    mystery: { name: '烟岚藕紫', spine: '#43384d', coverFrom: '#544661', coverTo: '#261f2c', accent: '#d3c2cf', text: '#f5f0f6' },
    ink: { name: '月白素笺', spine: '#cfc8b8', coverFrom: '#e5dfd1', coverTo: '#b8b09f', accent: '#365850', text: '#241e18' },
});

const BOOK_ROOT_TEMPLATES = Object.freeze([
    { file: 'README_看板.md', group: 'overview', label: '全书创作看板' },
    { file: '00_世界观与核心设定.md', group: 'world', label: '世界观与核心设定' },
    { file: '01_人物总览与关系网.md', group: 'characters', label: '人物总览与关系网' },
    { file: '02_总纲与分卷细纲.md', group: 'world', label: '总纲与分卷细纲' },
    { file: '03_时间线.md', group: 'timeline', label: '时间线（文本速览）' },
    { file: '03_时间线数据.json', group: 'timeline', label: '时间线数据（分支导图）' },
    { file: '04_伏笔台账.md', group: 'lore', label: '伏笔台账' },
    { file: '05_器物功法与资源图鉴.md', group: 'lore', label: '器物功法与资源图鉴' },
    { file: '06_势力地理与物价换算.md', group: 'world', label: '势力地理与物价换算' },
    { file: '07_灵感碎片与废案回收站.md', group: 'notes', label: '灵感碎片与废案回收站' },
    { file: '08_章节摘要与接力台账.md', group: 'notes', label: '章节摘要与接力台账' },
    { file: '09_马甲与信息差台账.md', group: 'lore', label: '马甲与信息差台账' },
    { file: '10_专有名词与命名防撞表.md', group: 'lore', label: '专有名词与命名防撞表' },
    { file: '11_用户修改记录.md', group: 'logs', label: '用户修改记录（供惊鸿整理）' },
]);

const RESERVED_WIN_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const writeQueues = new Map();

function enqueueWrite(key, task) {
    const prev = writeQueues.get(key) || Promise.resolve();
    const next = prev.then(task, task);
    const tail = next.catch(() => {}).finally(() => {
        if (writeQueues.get(key) === tail) writeQueues.delete(key);
    });
    writeQueues.set(key, tail);
    return next;
}

function nowStamp() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function compactStamp() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function assertSafeNameSegment(segment, label = '名称') {
    if (typeof segment !== 'string') throw new Error(`${label}必须为字符串。`);
    const trimmed = segment.trim();
    if (!trimmed) throw new Error(`${label}不能为空。`);
    if (trimmed === '.' || trimmed === '..' || trimmed.startsWith('.') || trimmed.startsWith('_')) {
        throw new Error(`${label}不能包含隐藏前缀或相对路径标记。`);
    }
    if (/[\\/:*?"<>|\r\n\0]/.test(trimmed)) {
        throw new Error(`${label}包含非法字符。`);
    }
    if (RESERVED_WIN_NAMES.test(trimmed)) {
        throw new Error(`${label}不能使用系统保留名称。`);
    }
    return trimmed;
}

const MAX_COVER_BYTES = 8 * 1024 * 1024;
const COVER_MIME_EXT = Object.freeze({
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
});

function parseCoverDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string') throw new Error('封面图片数据格式无效。');
    const trimmed = dataUrl.trim();
    const match = trimmed.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
        throw new Error('仅支持上传 PNG、JPG 或 WEBP 格式图片作为封面。');
    }
    const ext = COVER_MIME_EXT[match[1].toLowerCase()];
    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (!buffer.length) throw new Error('封面图片内容为空。');
    if (buffer.length > MAX_COVER_BYTES) {
        throw new Error('封面图片大小不能超过 8MB。');
    }
    return { ext, buffer };
}

function toLocalFileUrl(absPath, cacheTag = '') {
    const normalized = path.resolve(absPath).replace(/\\/g, '/');
    const url = normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
    return cacheTag ? `${url}?t=${encodeURIComponent(String(cacheTag))}` : url;
}

function resolveRootDir(customRoot) {
    return path.resolve(customRoot || process.env.VCP_NOVEL_ROOT || DEFAULT_NOVEL_ROOT);
}

function resolveBookDir(rootDir, bookId) {
    const safeBookId = assertSafeNameSegment(bookId, '书库目录名');
    const resolvedRoot = path.resolve(rootDir);
    const target = path.resolve(resolvedRoot, safeBookId);
    const rel = path.relative(resolvedRoot, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel !== safeBookId) {
        throw new Error('越界或非法的书库路径。');
    }
    return { bookId: safeBookId, bookDir: target };
}

function resolveInsideBook(bookDir, relPath) {
    if (typeof relPath !== 'string' || !relPath.trim()) {
        throw new Error('文件路径不能为空。');
    }
    const cleanRel = relPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (cleanRel.includes('..') || /^[a-zA-Z]:/.test(cleanRel) || cleanRel.includes('\0')) {
        throw new Error('检测到非法相对路径。');
    }
    const segments = cleanRel.split('/');
    for (const seg of segments) {
        if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
            throw new Error(`路径片段非法：${seg}`);
        }
        if (/[:*?"<>|]/.test(seg) || RESERVED_WIN_NAMES.test(seg.replace(/\.[^.]+$/, ''))) {
            throw new Error(`文件名包含非法字符：${seg}`);
        }
    }
    const base = path.resolve(bookDir);
    const target = path.resolve(base, ...segments);
    const rel = path.relative(base, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error('文件路径越界。');
    }
    return { relPath: segments.join('/'), absPath: target };
}

function countContentChars(text) {
    return String(text || '').replace(/\s+/g, '').length;
}

function stripRemarkBlockForCount(text) {
    const idx = String(text || '').indexOf(EDIT_MARKER_START);
    return idx >= 0 ? text.slice(0, idx) : String(text || '');
}

function pickThemeByGenre(genre = '') {
    const g = String(genre || '');
    if (g.includes('科幻') || g.includes('星际') || g.includes('赛博')) return 'scifi';
    if (g.includes('历史') || g.includes('宋') || g.includes('唐') || g.includes('明')) return 'history';
    if (g.includes('诡秘') || g.includes('悬疑') || g.includes('克苏鲁') || g.includes('推理')) return 'mystery';
    if (g.includes('仙') || g.includes('玄幻') || g.includes('武')) return 'xianxia';
    return 'ink';
}

function stripEditMarksSection(content) {
    const norm = String(content || '').replace(/\r\n/g, '\n');
    const idx = norm.indexOf(EDIT_MARKER_START);
    if (idx === -1) return norm.trimEnd();
    return norm.slice(0, idx).replace(/(?:\n+---\s*)$/, '').trimEnd();
}

function formatRemarkText(text, maxLen = 260) {
    const clean = String(text || '')
        .replace(/\r?\n+/g, ' ↵ ')
        .replace(/\|/g, '｜')
        .trim();
    if (!clean) return '（空）';
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function extractBodyLines(bodyText) {
    const rawLines = String(bodyText || '').split('\n');
    const items = [];
    let currentSection = '';
    for (let i = 0; i < rawLines.length; i++) {
        const trimmed = rawLines[i].trim();
        const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
        if (headingMatch) {
            currentSection = headingMatch[1].replace(/\|/g, '｜').trim().slice(0, 28);
        }
        if (!trimmed) continue;
        items.push({
            lineNo: i + 1,
            section: currentSection,
            text: trimmed,
        });
    }
    return items;
}

function formatLineLoc(items, fallbackRel = '') {
    if (!items || !items.length) return fallbackRel || '正文';
    const first = items[0];
    const last = items[items.length - 1];
    const linePart = first.lineNo === last.lineNo
        ? `第${first.lineNo}行`
        : `第${first.lineNo}-${last.lineNo}行`;
    return first.section ? `${linePart}（${first.section}）` : linePart;
}

function lcsDiffLineIndices(aLines, bLines) {
    const m = aLines.length;
    const n = bLines.length;
    let prefix = 0;
    while (prefix < m && prefix < n && aLines[prefix].text === bLines[prefix].text) {
        prefix++;
    }
    let suffix = 0;
    while (suffix < (m - prefix) && suffix < (n - prefix)
        && aLines[m - 1 - suffix].text === bLines[n - 1 - suffix].text) {
        suffix++;
    }

    const aMidEnd = m - suffix;
    const bMidEnd = n - suffix;
    const midA = aLines.slice(prefix, aMidEnd);
    const midB = bLines.slice(prefix, bMidEnd);
    if (midA.length === 0 && midB.length === 0) return [];

    // 返回未配对差异块 [{ delStart, delEnd, insStart, insEnd }]（相对于 aLines / bLines 索引）
    const midLenA = midA.length;
    const midLenB = midB.length;
    if (midLenA * midLenB > 180000) {
        return [{ delStart: prefix, delEnd: aMidEnd, insStart: prefix, insEnd: bMidEnd }];
    }

    const dp = Array.from({ length: midLenA + 1 }, () => new Int32Array(midLenB + 1));
    for (let i = midLenA - 1; i >= 0; i--) {
        for (let j = midLenB - 1; j >= 0; j--) {
            dp[i][j] = midA[i].text === midB[j].text
                ? dp[i + 1][j + 1] + 1
                : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }

    const matches = [];
    let i = 0;
    let j = 0;
    while (i < midLenA && j < midLenB) {
        if (midA[i].text === midB[j].text) {
            matches.push([prefix + i, prefix + j]);
            i++;
            j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            i++;
        } else {
            j++;
        }
    }
    matches.push([aMidEnd, bMidEnd]);

    const hunks = [];
    let prevA = prefix;
    let prevB = prefix;
    for (const [mA, mB] of matches) {
        if (mA > prevA || mB > prevB) {
            hunks.push({ delStart: prevA, delEnd: mA, insStart: prevB, insEnd: mB });
        }
        prevA = mA + 1;
        prevB = mB + 1;
    }
    return hunks;
}

function computeParagraphChanges(prevContent, nextContent, existed, cleanRel) {
    if (!existed) {
        const lines = extractBodyLines(stripEditMarksSection(nextContent));
        const preview = lines.slice(0, 3).map(l => l.text).join(' ↵ ');
        const changes = [{
            type: 'create',
            location: cleanRel,
            before: '（新建文档 · 原无内容）',
            after: preview || '（空文档）',
        }];
        return {
            changes,
            extraCount: 0,
            autoSummary: `新建文档：${formatRemarkText(preview, 44)}`,
        };
    }

    const oldBody = stripEditMarksSection(prevContent);
    const newBody = stripEditMarksSection(nextContent);
    if (oldBody === newBody) {
        return { changes: [], extraCount: 0, autoSummary: '' };
    }

    const oldLines = extractBodyLines(oldBody);
    const newLines = extractBodyLines(newBody);
    const hunks = lcsDiffLineIndices(oldLines, newLines);
    if (!hunks.length) {
        return { changes: [], extraCount: 0, autoSummary: '整理文档空行与排版' };
    }

    const maxHunks = 5;
    const sliceHunks = hunks.slice(0, maxHunks);
    const extraCount = Math.max(0, hunks.length - maxHunks);

    const changes = sliceHunks.map(h => {
        const del = oldLines.slice(h.delStart, h.delEnd);
        const ins = newLines.slice(h.insStart, h.insEnd);
        const location = ins.length ? formatLineLoc(ins, cleanRel) : `原${formatLineLoc(del, cleanRel)}`;
        if (del.length > 0 && ins.length > 0) {
            return {
                type: 'modify',
                location,
                before: del.map(d => d.text).join('\n'),
                after: ins.map(d => d.text).join('\n'),
            };
        }
        if (ins.length > 0) {
            return {
                type: 'add',
                location,
                before: '（原无此段 · 新增段落）',
                after: ins.map(d => d.text).join('\n'),
            };
        }
        return {
            type: 'delete',
            location,
            before: del.map(d => d.text).join('\n'),
            after: '（已删去该段内容）',
        };
    });

    const first = changes[0];
    const briefAfter = first.type === 'delete'
        ? `删去「${formatRemarkText(first.before, 26)}」`
        : formatRemarkText(first.after, 32);
    const autoSummary = hunks.length === 1
        ? `修订${first.location}：${briefAfter}`
        : `修订${first.location}等共 ${hunks.length} 处段落：${briefAfter}`;

    return { changes, extraCount, autoSummary };
}

function appendMarkdownRemark(content, entries) {
    const list = Array.isArray(entries) ? entries : [entries];
    const lines = list.map(e => (
        `- [${e.time}] 修改位置：${e.location} | 改动前：${formatRemarkText(e.before, 260)} | 改动后：${formatRemarkText(e.after, 260)} | 原因：${formatRemarkText(e.reason, 120)}`
    ));
    const text = String(content || '');
    const block = lines.join('\n');
    const markerIdx = text.indexOf(EDIT_MARKER_START);
    if (markerIdx >= 0) {
        const head = text.slice(0, markerIdx).trimEnd();
        const tail = text.slice(markerIdx).trimEnd();
        if (/##\s*修改备注/.test(tail)) {
            return `${head}\n\n${tail}\n${block}\n`;
        }
        return `${head}\n\n${tail}\n## 修改备注\n${block}\n`;
    }
    return `${text.trimEnd()}\n\n---\n${EDIT_MARKER_START}\n## 修改备注\n${block}\n`;
}

async function appendUserEditQueue(bookDir, { filePath, action, summary, details = '', changes = [] }) {
    const logPath = path.join(bookDir, USER_EDIT_LOG_FILE);
    const time = nowStamp();
    const id = `edit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (!await fs.pathExists(logPath)) {
        await fs.writeFile(logPath, [
            '# 用户修改记录（小说书库插件同步队列）',
            '',
            '> 本文件记录作者在「小说书库插件」或本地界面做出的手动编辑。',
            '> 惊鸿读取本文件并整理同步关联设定后，会将对应条目标记为 `[已由惊鸿整理同步]`。',
            '',
            '## 修改队列',
            '',
        ].join('\n'), 'utf8');
    }
    const existing = await fs.readFile(logPath, 'utf8');
    const cleanSummary = String(summary || '手动编辑更新').replace(/\r?\n/g, ' ').replace(/\|/g, '｜').trim();
    const cleanDetails = String(details || '').replace(/\r?\n/g, ' ').replace(/\|/g, '｜').trim();
    const entryLines = [
        `- [待惊鸿整理] \`${id}\` | ${time} | 文件：\`${filePath}\` | 操作：${action} | 摘要：${cleanSummary}${cleanDetails ? ` | 详情：${cleanDetails}` : ''}`,
    ];
    const safeChanges = Array.isArray(changes) ? changes : [];
    safeChanges.forEach((ch, idx) => {
        const locLabel = formatRemarkText(ch.location || filePath, 80);
        entryLines.push(`  - 改动段落 ${idx + 1}【${locLabel}】：`);
        entryLines.push(`    - 改动前：${formatRemarkText(ch.before, 600)}`);
        entryLines.push(`    - 改动后：${formatRemarkText(ch.after, 600)}`);
    });
    await fs.writeFile(logPath, `${existing.trimEnd()}\n${entryLines.join('\n')}\n`, 'utf8');
    return { id, time, status: 'pending', filePath, action, summary: cleanSummary, details: cleanDetails, changes: safeChanges };
}

function parseEditLogs(markdown) {
    const lines = String(markdown || '').split(/\r?\n/);
    const items = [];
    let currentItem = null;
    let currentChange = null;
    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const line = rawLine.trim();
        const match = line.match(/^-\s*\[(待惊鸿整理|已由惊鸿整理同步[^\]]*)\]\s*`([^`]+)`\s*\|\s*([^|]+)\|\s*文件：`([^`]+)`\s*\|\s*操作：([^|]+)\|\s*摘要：([^|]+)(?:\|\s*详情：(.+))?$/);
        if (match) {
            const statusText = match[1];
            currentItem = {
                id: match[2].trim(),
                status: statusText.startsWith('已由惊鸿整理同步') ? 'synced' : 'pending',
                statusLabel: statusText,
                time: match[3].trim(),
                filePath: match[4].trim(),
                action: match[5].trim(),
                summary: match[6].trim(),
                details: match[7] ? match[7].trim() : '',
                lineIndex: i,
                changes: [],
            };
            currentChange = null;
            items.push(currentItem);
            continue;
        }
        if (currentItem && /^\s{2,}-\s*/.test(rawLine)) {
            const locMatch = line.match(/^-\s*改动段落(?:\s*\d+)?【([^】]+)】[:：]?$/);
            if (locMatch) {
                currentChange = { location: locMatch[1].trim(), before: '', after: '' };
                currentItem.changes.push(currentChange);
                continue;
            }
            const beforeMatch = line.match(/^-\s*改动前[:：]\s*(.*)$/);
            if (beforeMatch && currentChange) {
                currentChange.before = beforeMatch[1].trim();
                continue;
            }
            const afterMatch = line.match(/^-\s*改动后[:：]\s*(.*)$/);
            if (afterMatch && currentChange) {
                currentChange.after = afterMatch[1].trim();
                continue;
            }
        } else if (line && !/^\s/.test(rawLine)) {
            currentItem = null;
            currentChange = null;
        }
    }
    return items;
}

const naturalCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNITS = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

function parseChineseNumeral(str) {
    let total = 0;
    let section = 0;
    let num = 0;
    for (const ch of String(str || '')) {
        if (ch in CN_DIGITS) {
            num = CN_DIGITS[ch];
        } else if (ch in CN_UNITS) {
            const unit = CN_UNITS[ch];
            if (unit === 10000) {
                section = (section + num) * unit;
                total += section;
                section = 0;
            } else {
                section += (num || (unit === 10 ? 1 : 0)) * unit;
            }
            num = 0;
        }
    }
    return total + section + num;
}

function normalizeSortKey(str) {
    return String(str || '').replace(/(^|[/\\_\s\-])(第|卷|部|集|篇|回)([零〇一二两三四五六七八九十百千万]+)/g, (_m, lead, prefix, cn) => {
        const val = parseChineseNumeral(cn);
        return `${lead}${prefix}${String(val).padStart(6, '0')}`;
    });
}

function compareChineseNatural(a, b) {
    return naturalCollator.compare(normalizeSortKey(a), normalizeSortKey(b));
}

function extractVolumeFromFileName(fileName) {
    const base = String(fileName || '').replace(/\.(md|txt|json)$/i, '');
    const m = base.match(/^((?:第[\d一二三四五六七八九十百千万]+卷|卷[\d一二三四五六七八九十百]+))[\s_·\-—:：]+(.+)$/);
    if (!m) return { volume: '', shortTitle: base };
    return { volume: m[1].trim(), shortTitle: m[2].trim() || base };
}

async function collectSubFiles(bookDir, subDirName, { maxDepth = 3 } = {}) {
    const rootSub = path.join(bookDir, subDirName);
    if (!await fs.pathExists(rootSub)) return { files: [], subDirs: [] };

    const files = [];
    const subDirs = [];

    const walk = async (dir, relParts, depth) => {
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
            if (entry.isDirectory()) {
                if (depth === 0 && subDirName === '正文') {
                    subDirs.push(entry.name);
                }
                if (depth < maxDepth) {
                    await walk(path.join(dir, entry.name), [...relParts, entry.name], depth + 1);
                }
                continue;
            }
            if (!entry.isFile()) continue;
            const relInsideSub = [...relParts, entry.name].join('/');
            const relPath = `${subDirName}/${relInsideSub}`;
            let volume = '';
            let title = entry.name.replace(/\.(md|txt|json)$/i, '');
            if (subDirName === '正文') {
                if (relParts.length > 0) {
                    volume = relParts[0];
                } else {
                    const parsed = extractVolumeFromFileName(entry.name);
                    if (parsed.volume) {
                        volume = parsed.volume;
                        title = parsed.shortTitle;
                    }
                }
            }
            files.push({
                name: entry.name,
                title,
                relPath,
                volume,
            });
        }
    };

    await walk(rootSub, [], 0);
    files.sort((a, b) => compareChineseNatural(a.relPath, b.relPath));
    subDirs.sort((a, b) => compareChineseNatural(a, b));
    return { files, subDirs };
}

const ALT_BRANCH_COLORS = ['#6cd4ff', '#c9a4ff', '#4fd1a5', '#f59e6b', '#f28b9c', '#8fa8ff'];

function formatYearDateLabel(year, dateStr, fallback) {
    const parts = [];
    if (year !== undefined && year !== null && String(year).trim()) {
        const yStr = String(year).trim();
        parts.push(/年$/.test(yStr) ? yStr : `${yStr}年`);
    }
    if (dateStr && String(dateStr).trim()) parts.push(String(dateStr).trim());
    return parts.join(' · ') || fallback;
}

function formatChapterRefLabel(chapterVal) {
    if (chapterVal === undefined || chapterVal === null) return '';
    const s = String(chapterVal).trim();
    if (!s) return '';
    if (/第.*章/.test(s)) return s;
    return `第${s}章`;
}

function resolveAxisNodeId(refId, mainNodes) {
    const key = String(refId || '').trim();
    if (!key) return null;
    if (mainNodes.some(n => n.id === key)) return key;
    const chMatch = key.match(/^ch(\d+)$/i);
    if (chMatch) {
        const targetNo = Number(chMatch[1]);
        for (const n of mainNodes) {
            const rangeMatch = String(n.id || '').match(/^ch(\d+)[_-](\d+)$/i);
            if (rangeMatch) {
                const start = Number(rangeMatch[1]);
                const end = Number(rangeMatch[2]);
                if (targetNo >= start && targetNo <= end) return n.id;
            }
        }
    }
    return null;
}

function convertStructuredTimelineFromRaw(data, bookTitle) {
    const fallbackTitle = String(data?.meta?.book || data?.bookTitle || bookTitle || '未命名作品');
    const branches = [
        { id: 'main', name: '主线正史', type: 'main', color: '#d8b473' },
    ];
    const rawNodes = [];

    const axisItems = Array.isArray(data?.mainAxis)
        ? data.mainAxis
        : Array.isArray(data?.events)
            ? data.events
            : Array.isArray(data?.timeline)
                ? data.timeline
                : [];

    const mainAxisNodes = [];
    let prevMainId = null;

    axisItems.forEach((item, idx) => {
        if (!item || typeof item !== 'object') return;
        const id = String(item.id || `axis-${idx + 1}`);
        const title = String(item.title || item.label || `节点 ${idx + 1}`);
        const timeLabel = String(
            item.timeLabel
            || formatYearDateLabel(item.year, item.date, `阶段 ${idx + 1}`)
        );
        const typeStr = String(item.type || '');
        const isMajor = Boolean(item.isMajor || /历史锚点|转折|高潮|里程碑/.test(typeStr));
        const keyEvents = Array.isArray(item.keyEvents) ? item.keyEvents.map(v => String(v).trim()).filter(Boolean) : [];
        const descParts = [];
        if (item.pov) descParts.push(`视角：${String(item.pov).trim()}`);
        if (item.details) descParts.push(String(item.details).trim());
        if (keyEvents.length > 0) descParts.push(keyEvents.map(ev => `- ${ev}`).join('\n'));
        if (item.description && !item.details) descParts.push(String(item.description).trim());

        let cause = String(item.cause || '');
        let outcome = String(item.outcome || '');
        if (!cause && item.causality) {
            const cText = String(item.causality).trim();
            const arrowIdx = cText.indexOf('→');
            if (arrowIdx > 0) {
                cause = cText.slice(0, arrowIdx).trim();
                if (!outcome) outcome = cText.slice(arrowIdx + 1).trim();
            } else {
                cause = cText;
            }
        }

        const node = {
            id,
            title,
            timeLabel,
            location: String(item.location || ''),
            branchId: 'main',
            parentId: item.parentId ? String(item.parentId) : prevMainId,
            mergeToId: item.mergeToId ? String(item.mergeToId) : null,
            isMajor,
            characters: Array.isArray(item.characters) ? item.characters.map(c => String(c).trim()).filter(Boolean) : [],
            cause,
            description: descParts.join('\n\n'),
            outcome,
            chapterRef: String(item.chapterRef || formatChapterRefLabel(item.chapter) || typeStr || ''),
            updatedAt: String(item.updatedAt || data?.meta?.version || nowStamp()),
        };
        if (Number.isFinite(Number(item.x)) && Number.isFinite(Number(item.y))) {
            node.x = Math.round(Number(item.x));
            node.y = Math.round(Number(item.y));
        }
        mainAxisNodes.push(node);
        rawNodes.push(node);
        prevMainId = id;
    });

    const futureItems = Array.isArray(data?.futureAnchors) ? data.futureAnchors : [];
    futureItems.forEach((f, idx) => {
        if (!f || typeof f !== 'object') return;
        const id = String(f.id || `future-${idx + 1}`);
        const node = {
            id,
            title: String(f.title || f.label || `远景锚点 ${idx + 1}`),
            timeLabel: formatYearDateLabel(f.year, f.date, `远景 ${idx + 1}`),
            location: String(f.location || ''),
            branchId: 'main',
            parentId: prevMainId,
            mergeToId: null,
            isMajor: true,
            characters: Array.isArray(f.characters) ? f.characters.map(c => String(c).trim()).filter(Boolean) : [],
            cause: '主线远景大纲锁定',
            description: String(f.description || f.details || f.label || ''),
            outcome: '远景大纲转折节点',
            chapterRef: '远景锚点',
            updatedAt: String(data?.meta?.version || nowStamp()),
        };
        rawNodes.push(node);
        prevMainId = id;
    });

    const darkItems = Array.isArray(data?.darkLines) ? data.darkLines : [];
    const knownChars = Array.from(new Set(mainAxisNodes.flatMap(n => n.characters || [])));
    darkItems.forEach((dl, idx) => {
        if (!dl || typeof dl !== 'object') return;
        const branchId = String(dl.id || `shadow-${idx + 1}`);
        const branchName = String(dl.label || dl.name || `暗线 ${idx + 1}`);
        branches.push({
            id: branchId,
            name: branchName,
            type: 'shadow',
            color: String(dl.color || ALT_BRANCH_COLORS[idx % ALT_BRANCH_COLORS.length]),
        });

        const refs = Array.isArray(dl.nodes)
            ? dl.nodes.map(ref => resolveAxisNodeId(ref, mainAxisNodes)).filter(Boolean)
            : [];
        const uniqueRefs = [];
        for (const r of refs) {
            if (!uniqueRefs.includes(r)) uniqueRefs.push(r);
        }
        const firstAnchor = uniqueRefs[0] || mainAxisNodes[0]?.id || null;
        const lastAnchor = uniqueRefs.length > 1 ? uniqueRefs[uniqueRefs.length - 1] : null;
        const desc = String(dl.description || '');
        const matchedChars = knownChars.filter(c => c.length >= 2 && (desc.includes(c) || branchName.includes(c)));

        rawNodes.push({
            id: `${branchId}-arc`,
            title: branchName,
            timeLabel: uniqueRefs.length
                ? `暗线脉络 · 共 ${uniqueRefs.length} 处交汇`
                : '并行暗线',
            location: '隐线与多方棋局',
            branchId,
            parentId: firstAnchor,
            mergeToId: lastAnchor && lastAnchor !== firstAnchor ? lastAnchor : null,
            isMajor: true,
            characters: matchedChars,
            cause: uniqueRefs.length ? `交汇节点：${Array.isArray(dl.nodes) ? dl.nodes.join(' → ') : uniqueRefs.join(' → ')}` : '',
            description: desc,
            outcome: lastAnchor ? `阶段合流至节点 ${lastAnchor}` : '',
            chapterRef: Array.isArray(dl.nodes) && dl.nodes.length ? `${dl.nodes[0]} ~ ${dl.nodes[dl.nodes.length - 1]}` : '暗线追踪',
            updatedAt: String(data?.meta?.version || nowStamp()),
        });
    });

    if (branches.length === 1) {
        branches.push(
            { id: 'shadow', name: '暗线布局', type: 'shadow', color: '#6cd4ff' },
            { id: 'whatif', name: '如果线（分支推演）', type: 'whatif', color: '#c9a4ff' },
        );
    }

    return { bookTitle: fallbackTitle, branches, rawNodes };
}

function normalizeTimelineData(raw, bookTitle = '未命名作品') {
    const data = Array.isArray(raw)
        ? { events: raw }
        : (raw && typeof raw === 'object' ? raw : {});

    const hasStandardNodes = Array.isArray(data.nodes);
    const hasAltStructured = !hasStandardNodes && (
        Array.isArray(data.mainAxis)
        || Array.isArray(data.events)
        || Array.isArray(data.timeline)
        || Array.isArray(data.darkLines)
        || Array.isArray(data.futureAnchors)
    );

    if (hasAltStructured) {
        const converted = convertStructuredTimelineFromRaw(data, bookTitle);
        const validIds = new Set(converted.rawNodes.map(n => n.id));
        const nodes = converted.rawNodes.map(n => ({
            ...n,
            parentId: n.parentId && n.parentId !== n.id && validIds.has(n.parentId) ? n.parentId : null,
            mergeToId: n.mergeToId && n.mergeToId !== n.id && validIds.has(n.mergeToId) ? n.mergeToId : null,
        }));
        return {
            version: 1,
            bookTitle: converted.bookTitle,
            updatedAt: String(data?.meta?.version || data?.updatedAt || nowStamp()),
            branches: converted.branches,
            nodes,
        };
    }

    const branches = Array.isArray(data.branches) && data.branches.length > 0
        ? data.branches.map((b, idx) => ({
            id: String(b.id || `branch-${idx + 1}`),
            name: String(b.name || `分支 ${idx + 1}`),
            type: String(b.type || (idx === 0 ? 'main' : 'side')),
            color: String(b.color || (idx === 0 ? '#d8b473' : '#6cd4ff')),
        }))
        : [
            { id: 'main', name: '主线正史', type: 'main', color: '#d8b473' },
            { id: 'shadow', name: '暗线布局', type: 'shadow', color: '#6cd4ff' },
            { id: 'whatif', name: '如果线（分支推演）', type: 'whatif', color: '#c9a4ff' },
        ];
    const validBranchIds = new Set(branches.map(b => b.id));
    const rawNodes = Array.isArray(data.nodes)
        ? data.nodes.map((n, idx) => {
            const item = {
                id: String(n.id || `node-${idx + 1}`),
                title: String(n.title || n.label || '未命名事件'),
                timeLabel: String(n.timeLabel || formatYearDateLabel(n.year, n.date, `节点 ${idx + 1}`)),
                location: String(n.location || ''),
                branchId: validBranchIds.has(String(n.branchId || '')) ? String(n.branchId) : branches[0].id,
                parentId: n.parentId ? String(n.parentId) : null,
                mergeToId: n.mergeToId ? String(n.mergeToId) : null,
                isMajor: Boolean(n.isMajor),
                characters: Array.isArray(n.characters) ? n.characters.map(c => String(c).trim()).filter(Boolean) : [],
                cause: String(n.cause || ''),
                description: String(n.description || ''),
                outcome: String(n.outcome || ''),
                chapterRef: String(n.chapterRef || ''),
                updatedAt: String(n.updatedAt || nowStamp()),
            };
            if (Number.isFinite(Number(n.x)) && Number.isFinite(Number(n.y))) {
                item.x = Math.round(Number(n.x));
                item.y = Math.round(Number(n.y));
            }
            return item;
        })
        : [];
    const validNodeIds = new Set(rawNodes.map(n => n.id));
    const nodes = rawNodes.map(n => ({
        ...n,
        parentId: n.parentId && n.parentId !== n.id && validNodeIds.has(n.parentId) ? n.parentId : null,
        mergeToId: n.mergeToId && n.mergeToId !== n.id && validNodeIds.has(n.mergeToId) ? n.mergeToId : null,
    }));
    return {
        version: 1,
        bookTitle: String(data.bookTitle || bookTitle),
        updatedAt: nowStamp(),
        branches,
        nodes,
    };
}

function renderTimelineMarkdown(timelineData) {
    const branchMap = new Map((timelineData.branches || []).map(b => [b.id, b.name]));
    const rows = (timelineData.nodes || []).map(n => {
        const star = n.isMajor ? '★ ' : '';
        const branch = branchMap.get(n.branchId) || n.branchId;
        const chars = (n.characters || []).join('、') || '-';
        const clean = v => String(v || '-').replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
        return `| ${clean(n.timeLabel)} | ${clean(branch)} | ${star}${clean(n.title)} | ${clean(n.location)} | ${clean(chars)} | ${clean(n.cause)} | ${clean(n.outcome)} | ${clean(n.chapterRef)} |`;
    });

    return [
        `# 《${timelineData.bookTitle}》编年与主线时间轴`,
        '',
        '> 本文件由「小说书库插件」根据 `03_时间线数据.json` 自动同步生成，可直接在导图视图中拖拽、新增分支与修改节点详情。',
        '',
        '## 分支图例',
        ...(timelineData.branches || []).map(b => `- **${b.name}**（\`${b.id}\` · 类型：${b.type}）`),
        '',
        '## 时间线总览',
        '| 时间点 | 所属分支 | 事件节点（★为重大） | 地点 | 涉及人物 | 触发原因 | 连锁后果/伏笔 | 对应章节 |',
        '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
        ...(rows.length ? rows : ['| 待补充 | 主线正史 | 暂无事件节点 | - | - | - | - | - |']),
        '',
        '---',
        EDIT_MARKER_START,
        '## 修改备注',
        `- [${nowStamp()}] 修改位置：全表同步 | 改动前：旧版时间轴 | 改动后：共 ${timelineData.nodes.length} 个时间节点，${timelineData.branches.length} 条分支 | 原因：由分支时间线导图保存同步`,
        '',
    ].join('\n');
}

function createSampleTimeline(bookTitle) {
    return normalizeTimelineData({
        bookTitle,
        branches: [
            { id: 'main', name: '主线正史', type: 'main', color: '#d8b473' },
            { id: 'shadow', name: '暗线布局', type: 'shadow', color: '#6cd4ff' },
            { id: 'whatif', name: '如果线 · 推演', type: 'whatif', color: '#c9a4ff' },
        ],
        nodes: [
            {
                id: 'n-1',
                title: '青崖观雨夜拾剑',
                timeLabel: '元历三年·秋',
                location: '南山青崖观',
                branchId: 'main',
                parentId: null,
                mergeToId: null,
                isMajor: true,
                characters: ['沈砚', '玄微道长'],
                cause: '山洪冲毁古碑，残剑青冥随灵脉裂隙现世。',
                description: '沈砚夜守山门时在雷火焦土中拾得半截残剑，剑脊微温，引动体内沉寂灵窍。',
                outcome: '获得核心器物【残剑·青冥】，引出玄微道长隐瞒三十年的旧誓。',
                chapterRef: '第001章',
            },
            {
                id: 'n-2',
                title: '入城试剑与暗桩初遇',
                timeLabel: '元历三年·冬',
                location: '云州外城长街',
                branchId: 'main',
                parentId: 'n-1',
                mergeToId: null,
                isMajor: false,
                characters: ['沈砚', '柳清霜'],
                cause: '青崖观灵米断供，沈砚携师门手书下山采买并顺路送信。',
                description: '风雪当铺前偶遇暗中查访残剑气息的柳清霜，两人各藏试探，达成半日同行之约。',
                outcome: '建立【沈砚—柳清霜】合作线；获得【半枚铜鱼符】。',
                chapterRef: '第002章',
            },
            {
                id: 'n-3',
                title: '黑市传出“三日前的假消息”',
                timeLabel: '元历三年·冬末',
                location: '云州地下鬼市',
                branchId: 'shadow',
                parentId: 'n-1',
                mergeToId: 'n-4',
                isMajor: false,
                characters: ['谢无咎', '柳清霜'],
                cause: '谢无咎提前推算出青崖古碑崩毁，刻意放出伪造剑谱作诱饵。',
                description: '借鬼市拍卖真假参半的《太白残卷》，试探各大宗门到底是谁真正盯上了青冥剑。',
                outcome: '成功将城守府与魔宗视线引偏三日，为主线沈砚争取喘息时间。',
                chapterRef: '第004章（暗线）',
            },
            {
                id: 'n-4',
                title: '雪夜文庙定策',
                timeLabel: '元历四年·春初',
                location: '云州废文庙',
                branchId: 'main',
                parentId: 'n-2',
                mergeToId: null,
                isMajor: true,
                characters: ['沈砚', '柳清霜', '谢无咎'],
                cause: '鬼市假消息发酵，各方人马齐聚云州城，沈砚与柳清霜被困内城。',
                description: '三人雪夜于文庙破案灯下首次交锋摊牌，各自保留七分底牌，定下“借刀试渊”之约。',
                outcome: '暗线与主线合流，正式拉开第一卷【云州风雪局】大幕。',
                chapterRef: '第006章',
            },
            {
                id: 'n-5',
                title: '如果沈砚当时交出残剑（废案/推演）',
                timeLabel: '元历四年·春初（分支）',
                location: '云州城守府',
                branchId: 'whatif',
                parentId: 'n-2',
                mergeToId: null,
                isMajor: false,
                characters: ['沈砚'],
                cause: '若沈砚选择稳妥避祸、主动献剑换取庇护。',
                description: '城守府实为暗桩，献剑后反被扣押审讯，师门亦受牵连。',
                outcome: '证明退让不可取，反向坐实正史必须智取合流。',
                chapterRef: '分支推演',
            },
        ],
    }, bookTitle);
}

function buildCharacterMarkdown({ name, role = '重要角色', faction = '待定', summary = '' }) {
    return [
        `# 角色档案：${name}`,
        '',
        '## 一、基础档案',
        `- **姓名 / 字号**：${name}`,
        `- **定位 / 阵营**：${role} · ${faction}`,
        '- **生年与当前年龄**：待补充',
        '- **外貌衣着**：待补充',
        `- **性格核心与执念**：${summary || '待补充'}`,
        '- **软肋 / 忌惮**：待补充',
        '',
        '## 二、语言指纹与标杆台词',
        '- **自称 / 他称习惯**：待补充',
        '- **说话节奏与用词特征**：待补充',
        '- **标杆原话**：',
        '  > 「待补充一句最能立住该角色魂魄的台词。」',
        '',
        '## 三、当前持有物品清单',
        '| 物品名 | 品阶/特性 | 来源（何时何章、通过何种方式/从何人处得到） | 效用与代价限制 | 当前状态 |',
        '| :--- | :--- | :--- | :--- | :--- |',
        '| 示例物品 | 凡品 | 开篇随身携带 | 待补充 | 完好持有 |',
        '',
        '## 四、已失去 / 消耗 / 损毁物品记录（防吃书）',
        '| 物品名 | 失去时间与章节 | 失去方式与去向（被毁/耗尽/献祭/赠予何人/被夺/遗失） | 后续隐患或伏笔 |',
        '| :--- | :--- | :--- | :--- |',
        '| 暂无 | - | - | - |',
        '',
        '## 五、技能与功法账本',
        '### 已掌握',
        '| 功法/技能名 | 来源（师承/机缘/悟道/序列） | 当前境界/熟练度 | 核心效果 | 施展代价与反噬限制 |',
        '| :--- | :--- | :--- | :--- | :--- |',
        '| 待补充 | - | 初窥门径 | - | - |',
        '',
        '### 已废弃 / 散功 / 失效能力',
        '| 名称 | 失效章节与原因 | 遗留影响 |',
        '| :--- | :--- | :--- |',
        '| 暂无 | - | - |',
        '',
        '## 六、资金与关键消耗品余量',
        '- **货币 / 灵石 / 信用点**：待补充',
        '- **消耗性底牌（符箓/丹药/弹药/魔药材料）**：待补充',
        '',
        '## 七、明暗底牌与信息差',
        '- **外人知晓的明面手段**：待补充',
        '- **真正隐藏的底牌与秘密**：待补充',
        '',
        '## 八、人物弧光与关键履历',
        `- [${nowStamp()}] 建档初始化。`,
        '',
        '---',
        EDIT_MARKER_START,
        '## 修改备注',
        `- [${nowStamp()}] 修改位置：新建档案 | 改动前：无 | 改动后：创建角色《${name}》基础档案与得失账本 | 原因：初始化角色仓库`,
        '',
    ].join('\n');
}

function buildInitialBookFiles({ title, genre, author, summary, coverTheme, withSampleData }) {
    const themeKey = coverTheme && COVER_THEMES[coverTheme] ? coverTheme : pickThemeByGenre(genre);
    const theme = COVER_THEMES[themeKey];
    const now = nowStamp();
    const bookMeta = {
        id: title,
        title,
        genre: genre || '仙侠玄幻',
        author: author || '作者',
        summary: summary || '一部待雕琢的故事。',
        status: '连载创作中',
        coverTheme: themeKey,
        palette: theme,
        createdAt: now,
        updatedAt: now,
    };

    const timeline = withSampleData
        ? createSampleTimeline(title)
        : normalizeTimelineData({
            bookTitle: title,
            branches: [
                { id: 'main', name: '主线正史', type: 'main', color: '#d8b473' },
                { id: 'shadow', name: '暗线布局', type: 'shadow', color: '#6cd4ff' },
                { id: 'whatif', name: '如果线（推演）', type: 'whatif', color: '#c9a4ff' },
            ],
            nodes: [
                {
                    id: 'n-1',
                    title: '故事起点',
                    timeLabel: '开篇时刻',
                    location: '初始舞台',
                    branchId: 'main',
                    parentId: null,
                    mergeToId: null,
                    isMajor: true,
                    characters: [withSampleData ? '沈砚' : '主角'],
                    cause: '世界的第一块多米诺骨牌落下。',
                    description: '点击编辑本节点，完善开篇事件的地点、因果与涉及人物。',
                    outcome: '拉开全书序幕。',
                    chapterRef: '第001章',
                },
            ],
        }, title);

    const files = {
        'book.json': JSON.stringify(bookMeta, null, 2),
        'README_看板.md': [
            `# 《${title}》创作看板`,
            '',
            `- **题材**：${bookMeta.genre}`,
            `- **作者**：${bookMeta.author}`,
            `- **当前状态**：${bookMeta.status}`,
            `- **简介**：${bookMeta.summary}`,
            `- **最近更新时间**：${now}`,
            '',
            '## 当前进度与下一章目标',
            '- **最新章节**：第001章（筹备中）',
            '- **当前推进主线**：搭建开篇冲突与核心人物出场',
            '- **待填急迫伏笔**：见 `04_伏笔台账.md`',
            '',
        ].join('\n'),
        '00_世界观与核心设定.md': [
            `# 《${title}》世界观与核心设定`,
            '',
            '## 一、核心规则 / 力量或科技体系',
            '- **体系划分**：待补充',
            '- **晋升途径与代价/反噬**：必须明确获得力量的代价与失控风险。',
            '',
            '## 二、微观生活质感与社会结构',
            '- **衣食住行与日常细节**：待补充',
            '',
            '## 三、本书个人文风锚点',
            '- **叙事基调**：待作者提供样章或指定（如：清雅留白 / 稳健谋略 / 诡秘悬疑 / 史实质感）。',
            '',
        ].join('\n'),
        '01_人物总览与关系网.md': [
            `# 《${title}》人物总览与关系网`,
            '',
            '| 角色名 | 阵营/身份 | 核心标签 | 当前状态/境界/官职 | 出场章节 | 档案路径 |',
            '| :--- | :--- | :--- | :--- | :--- | :--- |',
            withSampleData
                ? '| 沈砚 | 青崖观小道士 | 主角 / 谨慎求道 | 启灵境 | 第001章 | `角色档案/沈砚.md` |\n| 柳清霜 | 巡查司密探 | 同行盟友 / 各怀底牌 | 三品武夫 | 第002章 | `角色档案/柳清霜.md` |\n| 谢无咎 | 鬼市掌灯人 | 幕后弈手 / 信息差操盘 | 未知 | 第004章 | `角色档案/谢无咎.md` |'
                : '| 待建角色 | - | - | - | - | `角色档案/` |',
            '',
            '## 核心阵营与关系脉络',
            '- 待随剧情推进补充。',
            '',
        ].join('\n'),
        '02_总纲与分卷细纲.md': [
            `# 《${title}》总纲与分卷细纲`,
            '',
            '## 全书核心主题与主线',
            `- ${bookMeta.summary}`,
            '',
            '## 第一卷',
            '- **情绪节奏**：`暗流铺垫 → 智斗布局 → 高燃爆发 → 收获盘点 → 烟火余韵`',
            '- **分章细纲**：',
            '  - 第001章：开篇定调，建立主角困境与初始钩子。',
            '',
        ].join('\n'),
        [TIMELINE_DATA_FILE]: JSON.stringify(timeline, null, 2),
        [TIMELINE_MD_FILE]: renderTimelineMarkdown(timeline),
        '04_伏笔台账.md': [
            `# 《${title}》伏笔台账`,
            '',
            '| 状态 | 伏笔编号 | 埋设章节 | 伏笔内容 | 预设回收章节与触发条件 |',
            '| :--- | :--- | :--- | :--- | :--- |',
            withSampleData
                ? '| [待回收] | F-01 | 第001章 | 残剑青冥剑脊上的裂纹为何遇血反而愈合 | 第一卷卷末揭晓其真名为前朝镇岳剑碎片 |\n| [待回收] | F-02 | 第002章 | 柳清霜袖中半枚铜鱼符与青崖观后山锁龙井吻合 | 第二卷入京时触发宗室密档 |'
                : '| [待回收] | F-01 | 第001章 | 示例伏笔占位 | 待规划 |',
            '',
        ].join('\n'),
        '05_器物功法与资源图鉴.md': [
            `# 《${title}》器物功法与资源图鉴（跨角色流转链）`,
            '',
            '| 名称 | 类别/品阶 | 能力与负面代价 | 最初出处 | 流转路径（甲→乙→现状） | 当前归属 |',
            '| :--- | :--- | :--- | :--- | :--- | :--- |',
            withSampleData
                ? '| 残剑·青冥 | 残缺古剑 | 可斩阴邪，但每次拔剑损耗持剑者一分生机 | 南山古碑裂缝 | 古碑现世 → 沈砚拾得 | 沈砚 |'
                : '| 待登记 | - | - | - | - | - |',
            '',
        ].join('\n'),
        '06_势力地理与物价换算.md': [
            `# 《${title}》势力地理与物价换算`,
            '',
            '## 势力格局与暗桩',
            '- 待补充',
            '',
            '## 地理里程与常规行路耗时',
            '- 待补充（防止人物瞬移穿帮）',
            '',
            '## 货币与战力换算标尺',
            '- 待补充（日常物价锚点，避免经济体系崩坏）',
            '',
        ].join('\n'),
        '07_灵感碎片与废案回收站.md': [
            `# 《${title}》灵感碎片与废案回收站`,
            '',
            '> 存放暂未采用的好点子、对话金句或被砍掉的旧设定，随时可翻找复用。',
            '',
        ].join('\n'),
        '08_章节摘要与接力台账.md': [
            `# 《${title}》章节摘要与接力台账`,
            '',
            '> 每章定稿后记录 150~250 字快照（起止时空、进展、人物即时状态、下章钩子），保障百万字长篇无缝接力。',
            '',
        ].join('\n'),
        '09_马甲与信息差台账.md': [
            `# 《${title}》马甲与信息差台账`,
            '',
            '> 严格标明「谁知道真身 / 谁误判了真相 / 谁完全不知情」，彻底杜绝上帝视角泄密。',
            '',
            '## 马甲与化身档案',
            '- 暂无',
            '',
            '## 重大秘密知情圈',
            '| 机密事项 | 完全知情者 | 半知情/被误导者 | 完全不知情者 |',
            '| :--- | :--- | :--- | :--- |',
            '| 待补充 | - | - | - |',
            '',
        ].join('\n'),
        '10_专有名词与命名防撞表.md': [
            `# 《${title}》专有名词与命名防撞表`,
            '',
            '- **已用人名**：' + (withSampleData ? '沈砚、玄微道长、柳清霜、谢无咎' : '暂无'),
            '- **已用地名**：' + (withSampleData ? '南山青崖观、云州外城、鬼市、废文庙' : '暂无'),
            '- **宗门字辈 / 官职 / 招式规范写法**：暂无',
            '',
        ].join('\n'),
        [USER_EDIT_LOG_FILE]: [
            '# 用户修改记录（小说书库插件同步队列）',
            '',
            '> 本文件记录作者在「小说书库插件」或本地界面做出的手动编辑。',
            '> 惊鸿读取本文件并整理同步关联设定后，会将对应条目标记为 `[已由惊鸿整理同步]`。',
            '',
            '## 修改队列',
            '',
        ].join('\n'),
    };

    const extraFiles = {};
    if (withSampleData) {
        extraFiles['角色档案/沈砚.md'] = [
            '# 角色档案：沈砚',
            '',
            '## 一、基础档案',
            '- **姓名 / 字号**：沈砚（道号观微）',
            '- **定位 / 阵营**：主角 · 南山青崖观',
            '- **生年与当前年龄**：元历前十三年生，初登场十六岁',
            '- **外貌衣着**：洗得发白的青布道袍，眉目清隽，习惯在袖袋里另藏一块干粮',
            '- **性格核心与执念**：面上温吞守礼，实则凡事算足三步退路，心怀查明师门旧劫之执念',
            '- **软肋 / 忌惮**：念旧重情，绝不拿无辜百姓做局中弃子',
            '',
            '## 二、语言指纹与标杆台词',
            '- **自称 / 他称习惯**：自称“贫道”或“晚辈”，常叫师父“老道长”',
            '- **说话节奏与用词特征**：语速平和，常把最狠的杀招藏在商量口吻里',
            '- **标杆原话**：',
            '  > 「能用三文钱绕开的事，何必动那半寸剑锋？」',
            '',
            '## 三、当前持有物品清单',
            '| 物品名 | 品阶/特性 | 来源（何时何章、通过何种方式/从何人处得到） | 效用与代价限制 | 当前状态 |',
            '| :--- | :--- | :--- | :--- | :--- |',
            '| 残剑·青冥 | 残缺古剑 | 第001章雨夜于青崖古碑裂缝拾得 | 可斩阴邪；每次强行催动损耗一分生机 | 完好持有（布条缠鞘） |',
            '| 半枚铜鱼符 | 信物 | 第002章雪夜与柳清霜定约时作为凭证暂执 | 云州暗桩接应信物 | 贴身藏于内袋 |',
            '',
            '## 四、已失去 / 消耗 / 损毁物品记录（防吃书）',
            '| 物品名 | 失去时间与章节 | 失去方式与去向（被毁/耗尽/献祭/赠予何人/被夺/遗失） | 后续隐患或伏笔 |',
            '| :--- | :--- | :--- | :--- |',
            '| 避雷木符 | 第001章 | 护住山门香火案时碎裂耗尽 | 暴露山门曾有雷火引动之痕迹 |',
            '',
            '## 五、技能与功法账本',
            '### 已掌握',
            '| 功法/技能名 | 来源（师承/机缘/悟道/序列） | 当前境界/熟练度 | 核心效果 | 施展代价与反噬限制 |',
            '| :--- | :--- | :--- | :--- | :--- |',
            '| 青崖吐纳诀 | 玄微道长自幼口传心授 | 第三重（圆融） | 敛息养气，极擅隐匿修为气息 | 几乎无正面破阵爆发力 |',
            '',
            '### 已废弃 / 散功 / 失效能力',
            '| 名称 | 失效章节与原因 | 遗留影响 |',
            '| :--- | :--- | :--- |',
            '| 暂无 | - | - |',
            '',
            '## 六、资金与关键消耗品余量',
            '- **货币**：碎银四两二钱、铜钱三百二十文',
            '- **消耗品**：止血散两包、神行纸符一张',
            '',
            '## 七、明暗底牌与信息差',
            '- **外人知晓的明面手段**：只会基础养生吐纳的小道士',
            '- **真正隐藏的底牌与秘密**：灵窍已与青冥剑碎片共鸣，可提前感知十丈内杀意',
            '',
            '## 八、人物弧光与关键履历',
            '- [第001章] 拾得残剑，踏入因果漩涡。',
            '- [第002章] 下山入云州，与柳清霜初遇周旋。',
            '',
        ].join('\n');
        extraFiles['角色档案/柳清霜.md'] = buildCharacterMarkdown({
            name: '柳清霜',
            role: '重要配角',
            faction: '云州巡查司',
            summary: '外冷内敏、重规矩又懂变通，暗查十年前旧案失踪的同僚下落。',
        });
        extraFiles['正文/第001章_雨夜拾剑.md'] = [
            '# 第001章 雨夜拾剑',
            '',
            '九月的秋雨下到三更，青崖观后山的瓦檐终于顺着铜铃滴出了一条水线。',
            '',
            '沈砚提着半截油纸灯笼站在石阶尽头，先把屋檐下最后两捆干柴拖进偏殿，又顺手把门槛外那块松动的青石踩实——山里夜风重，明早若有人踩翻了绊脚，清扫起来又得多费半个时辰。',
            '',
            '山崖西侧突然传来一声闷响，不像是老松折枝，倒像是地底有石头整块裂开。',
            '',
            '他并没有立刻提步往响声处奔去，而是先退回廊下吹熄了灯笼，借着天际偶然扯过的一缕薄电，细细朝西崖望去。',
            '',
            '---',
            EDIT_MARKER_START,
            '## 修改备注',
            `- [${now}] 修改位置：示例开篇 | 改动前：无 | 改动后：建立示范章节初稿 | 原因：初始化示范藏书`,
            '',
        ].join('\n');
    }

    return { bookMeta, files: { ...files, ...extraFiles } };
}

class NovelLibraryService {
    constructor(options = {}) {
        this.rootDir = resolveRootDir(options.rootDir);
    }

    getRootDir() {
        return this.rootDir;
    }

    async ensureRoot() {
        await fs.ensureDir(this.rootDir);
    }

    async listBooks() {
        await this.ensureRoot();
        const entries = await fs.readdir(this.rootDir, { withFileTypes: true });
        const books = [];
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
            try {
                const summary = await this.summarizeBook(entry.name);
                books.push(summary);
            } catch (error) {
                console.warn(`[NovelLibrary] 跳过无效书库目录 ${entry.name}:`, error.message);
            }
        }
        books.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        return books;
    }

    async summarizeBook(bookId) {
        const { bookId: safeId, bookDir } = resolveBookDir(this.rootDir, bookId);
        if (!await fs.pathExists(bookDir)) throw new Error(`未找到小说仓库：${safeId}`);

        let meta = null;
        const metaPath = path.join(bookDir, 'book.json');
        if (await fs.pathExists(metaPath)) {
            try {
                meta = await fs.readJson(metaPath);
            } catch (_e) {
                meta = null;
            }
        }
        const genre = meta?.genre || '未分类';
        const themeKey = meta?.coverTheme && COVER_THEMES[meta.coverTheme] ? meta.coverTheme : pickThemeByGenre(genre);
        const palette = COVER_THEMES[themeKey];

        // 并行统计正文章节与字数（支持分卷子目录）、角色数、时间线与待整理记录
        const [chapterRes, charRes, timelineRes, logMd, stat] = await Promise.all([
            collectSubFiles(bookDir, '正文'),
            collectSubFiles(bookDir, '角色档案'),
            fs.pathExists(path.join(bookDir, TIMELINE_DATA_FILE))
                .then(exists => (exists ? fs.readJson(path.join(bookDir, TIMELINE_DATA_FILE)).catch(() => null) : null)),
            fs.pathExists(path.join(bookDir, USER_EDIT_LOG_FILE))
                .then(exists => (exists ? fs.readFile(path.join(bookDir, USER_EDIT_LOG_FILE), 'utf8').catch(() => '') : '')),
            fs.stat(bookDir),
        ]);

        const textChapters = chapterRes.files.filter(ch => /\.(md|txt)$/i.test(ch.name));
        const chapterContents = await Promise.all(
            textChapters.map(ch => fs.readFile(path.join(bookDir, ...ch.relPath.split('/')), 'utf8').catch(() => ''))
        );
        const chapterCount = textChapters.length;
        const wordCount = chapterContents.reduce((sum, raw) => sum + countContentChars(stripRemarkBlockForCount(raw)), 0);
        const characterCount = charRes.files.filter(c => /\.(md|txt)$/i.test(c.name)).length;
        const timelineNodeCount = timelineRes ? normalizeTimelineData(timelineRes, meta?.title || safeId).nodes.length : 0;
        const pendingEditCount = logMd ? parseEditLogs(logMd).filter(item => item.status === 'pending').length : 0;
        const updatedAt = meta?.updatedAt || stat.mtime.toISOString();

        let coverImage = null;
        let coverImageUrl = null;
        if (typeof meta?.coverImage === 'string' && meta.coverImage.trim()) {
            try {
                const { relPath: cleanCoverRel, absPath: coverAbs } = resolveInsideBook(bookDir, meta.coverImage);
                if (/\.(png|jpg|jpeg|webp)$/i.test(cleanCoverRel) && await fs.pathExists(coverAbs)) {
                    coverImage = cleanCoverRel;
                    coverImageUrl = toLocalFileUrl(coverAbs, meta?.coverUpdatedAt || updatedAt);
                }
            } catch (_e) { /* ignore invalid cover ref */ }
        }

        return {
            id: safeId,
            title: meta?.title || safeId,
            genre,
            author: meta?.author || '作者',
            summary: meta?.summary || '暂无简介',
            status: meta?.status || '连载创作中',
            coverTheme: themeKey,
            palette: meta?.palette || palette,
            coverImage,
            coverImageUrl,
            chapterCount,
            wordCount,
            characterCount,
            timelineNodeCount,
            pendingEditCount,
            createdAt: meta?.createdAt || stat.birthtime.toISOString(),
            updatedAt,
        };
    }

    async createBook(payload = {}) {
        const title = assertSafeNameSegment(payload.title || '', '书名');
        await this.ensureRoot();
        const { bookDir } = resolveBookDir(this.rootDir, title);
        if (await fs.pathExists(bookDir)) {
            throw new Error(`书库中已存在名为《${title}》的目录，请更换书名或直接打开已有仓库。`);
        }

        await enqueueWrite(bookDir, async () => {
            await fs.ensureDir(bookDir);
            for (const sub of ['角色档案', '考据资料', '快照备份', '正文']) {
                await fs.ensureDir(path.join(bookDir, sub));
            }
            const { files } = buildInitialBookFiles({
                title,
                genre: payload.genre,
                author: payload.author,
                summary: payload.summary,
                coverTheme: payload.coverTheme,
                withSampleData: Boolean(payload.withSampleData),
            });
            for (const [rel, content] of Object.entries(files)) {
                const { absPath } = resolveInsideBook(bookDir, rel);
                await fs.ensureDir(path.dirname(absPath));
                await fs.writeFile(absPath, content, 'utf8');
            }
        });
        if (payload.coverDataUrl) {
            await this.setBookCover(title, { coverDataUrl: payload.coverDataUrl });
        }
        return this.summarizeBook(title);
    }

    async getBookWorkspace(bookId) {
        const { bookId: safeId, bookDir } = resolveBookDir(this.rootDir, bookId);
        const timelinePath = path.join(bookDir, TIMELINE_DATA_FILE);

        const [
            book,
            rootTemplateExists,
            rootDirEntries,
            charRes,
            refRes,
            chapRes,
            snapRes,
            rawTimeline,
            editLogs,
        ] = await Promise.all([
            this.summarizeBook(safeId),
            Promise.all(BOOK_ROOT_TEMPLATES.map(async tpl => ({
                relPath: tpl.file,
                label: tpl.label,
                group: tpl.group,
                exists: await fs.pathExists(path.join(bookDir, tpl.file)),
            }))),
            fs.readdir(bookDir, { withFileTypes: true }),
            collectSubFiles(bookDir, '角色档案'),
            collectSubFiles(bookDir, '考据资料'),
            collectSubFiles(bookDir, '正文'),
            collectSubFiles(bookDir, '快照备份'),
            fs.pathExists(timelinePath)
                .then(exists => (exists ? fs.readJson(timelinePath).catch(() => null) : null)),
            this.listEditLogs(safeId),
        ]);

        const rootFiles = [...rootTemplateExists];
        for (const entry of rootDirEntries) {
            if (!entry.isFile() || entry.name.startsWith('.')) continue;
            if (entry.name === 'book.json') continue;
            if (BOOK_ROOT_TEMPLATES.some(t => t.file === entry.name)) continue;
            if (/\.(md|txt|json)$/i.test(entry.name)) {
                rootFiles.push({
                    relPath: entry.name,
                    label: entry.name.replace(/\.(md|txt|json)$/i, ''),
                    group: 'notes',
                    exists: true,
                });
            }
        }

        const volumeSet = new Set(chapRes.subDirs);
        for (const ch of chapRes.files) {
            if (ch.volume) volumeSet.add(ch.volume);
        }
        const volumes = Array.from(volumeSet).sort((a, b) => compareChineseNatural(a, b));
        const timeline = normalizeTimelineData(rawTimeline || { bookTitle: book.title, nodes: [] }, book.title);

        return {
            book,
            bookDir,
            outline: {
                rootFiles,
                characters: charRes.files,
                references: refRes.files,
                chapters: chapRes.files,
                snapshots: snapRes.files,
                volumes,
            },
            timeline,
            editLogs,
            coverThemes: COVER_THEMES,
        };
    }

    async searchBookContent(bookId, query = '', options = {}) {
        const { bookDir } = resolveBookDir(this.rootDir, bookId);
        const q = String(query || '').trim();
        if (!q) return { query: '', totalFilesMatched: 0, results: [] };
        const qLower = q.toLowerCase();
        const limit = Math.max(1, Math.min(100, Number(options.limit) || 60));
        const includeSnapshots = Boolean(options.includeSnapshots);

        const [rootEntries, chapRes, charRes, refRes, snapRes] = await Promise.all([
            fs.readdir(bookDir, { withFileTypes: true }),
            collectSubFiles(bookDir, '正文'),
            collectSubFiles(bookDir, '角色档案'),
            collectSubFiles(bookDir, '考据资料'),
            includeSnapshots ? collectSubFiles(bookDir, '快照备份') : Promise.resolve({ files: [] }),
        ]);

        const tplMap = new Map(BOOK_ROOT_TEMPLATES.map(t => [t.file, t]));
        const candidates = [];
        for (const entry of rootEntries) {
            if (!entry.isFile() || entry.name.startsWith('.') || entry.name === 'book.json') continue;
            if (!/\.(md|txt|json)$/i.test(entry.name)) continue;
            const tpl = tplMap.get(entry.name);
            candidates.push({
                relPath: entry.name,
                label: tpl ? tpl.label : entry.name.replace(/\.(md|txt|json)$/i, ''),
                group: tpl ? tpl.group : 'notes',
                volume: '',
            });
        }
        for (const c of charRes.files) candidates.push({ ...c, label: `角色：${c.title}`, group: 'characters' });
        for (const r of refRes.files) candidates.push({ ...r, label: `考据：${r.title}`, group: 'notes' });
        for (const ch of chapRes.files) candidates.push({ ...ch, label: ch.title, group: 'chapters' });
        for (const s of snapRes.files) candidates.push({ ...s, label: `快照：${s.title}`, group: 'logs' });

        const results = [];
        await Promise.all(candidates.map(async item => {
            const absPath = path.join(bookDir, ...item.relPath.split('/'));
            let stat;
            try {
                stat = await fs.stat(absPath);
            } catch {
                return;
            }
            if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return;
            const text = await fs.readFile(absPath, 'utf8').catch(() => '');
            const titleMatched = String(item.label).toLowerCase().includes(qLower)
                || String(item.relPath).toLowerCase().includes(qLower);

            const lines = text.split(/\r?\n/);
            const matches = [];
            let matchCount = 0;
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];
                const pos = line.toLowerCase().indexOf(qLower);
                if (pos === -1) continue;
                matchCount += 1;
                if (matches.length < 3) {
                    const start = Math.max(0, pos - 22);
                    const end = Math.min(line.length, pos + q.length + 34);
                    const prefix = start > 0 ? '…' : '';
                    const suffix = end < line.length ? '…' : '';
                    matches.push({
                        lineNo: i + 1,
                        snippet: `${prefix}${line.slice(start, end).trim()}${suffix}`,
                        matchedText: line.slice(pos, pos + q.length),
                    });
                }
            }
            if (!titleMatched && matchCount === 0) return;
            results.push({
                relPath: item.relPath,
                label: item.label,
                group: item.group,
                volume: item.volume || '',
                titleMatched,
                matchCount,
                matches,
            });
        }));

        results.sort((a, b) => {
            if (a.titleMatched !== b.titleMatched) return a.titleMatched ? -1 : 1;
            if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
            return compareChineseNatural(a.relPath, b.relPath);
        });

        return {
            query: q,
            totalFilesMatched: results.length,
            results: results.slice(0, limit),
        };
    }

    async readBookFile(bookId, relPath) {
        const { bookId: safeId, bookDir } = resolveBookDir(this.rootDir, bookId);
        const { relPath: cleanRel, absPath } = resolveInsideBook(bookDir, relPath);
        if (!await fs.pathExists(absPath)) {
            throw new Error(`文件不存在：${cleanRel}`);
        }
        const stat = await fs.stat(absPath);
        if (!stat.isFile()) throw new Error(`目标不是文件：${cleanRel}`);
        const content = await fs.readFile(absPath, 'utf8');
        return {
            bookId: safeId,
            relPath: cleanRel,
            content,
            size: stat.size,
            updatedAt: stat.mtime.toISOString(),
            readonly: cleanRel.startsWith('快照备份/'),
        };
    }

    async saveBookFile(bookId, relPath, content, options = {}) {
        const { bookId: safeId, bookDir } = resolveBookDir(this.rootDir, bookId);
        const { relPath: cleanRel, absPath } = resolveInsideBook(bookDir, relPath);
        if (cleanRel.startsWith('快照备份/')) {
            throw new Error('快照备份目录为历史留档只读区，不允许直接覆写。');
        }
        if (typeof content !== 'string') throw new Error('文件内容必须为文本。');

        return enqueueWrite(bookDir, async () => {
            await fs.ensureDir(path.dirname(absPath));
            const existed = await fs.pathExists(absPath);
            const prevContent = existed ? await fs.readFile(absPath, 'utf8') : '';
            let snapshotPath = null;
            if (existed && options.createSnapshot) {
                const ext = path.extname(cleanRel) || '.md';
                const base = path.basename(cleanRel, ext);
                const snapRel = `快照备份/${base}_${compactStamp()}${ext}`;
                const snapAbs = path.join(bookDir, snapRel);
                await fs.ensureDir(path.dirname(snapAbs));
                await fs.copy(absPath, snapAbs);
                snapshotPath = snapRel;
            }

            const { changes, extraCount, autoSummary } = computeParagraphChanges(prevContent, content, existed, cleanRel);
            const rawSummary = String(options.summary || '').trim();
            const isGenericSummary = !rawSummary
                || rawSummary === `更新 ${cleanRel}`
                || rawSummary === '插件内更新内容'
                || rawSummary === '插件内新建文件';
            const summary = isGenericSummary
                ? (autoSummary || (existed ? `更新 ${cleanRel}` : '插件内新建文件'))
                : rawSummary;

            let finalContent = content;
            const shouldAppendRemark = /\.md$/i.test(cleanRel)
                && cleanRel !== USER_EDIT_LOG_FILE
                && options.appendRemark !== false;
            if (shouldAppendRemark) {
                const stamp = nowStamp();
                const defaultReason = isGenericSummary
                    ? '作者通过小说书库插件直接修改'
                    : `${summary}（作者通过小说书库插件修改）`;
                const reason = options.reason || defaultReason;
                if (changes.length > 0) {
                    const remarkEntries = changes.map(ch => ({
                        time: stamp,
                        location: options.location || `${cleanRel} · ${ch.location}`,
                        before: ch.before,
                        after: ch.after,
                        reason,
                    }));
                    if (extraCount > 0) {
                        remarkEntries.push({
                            time: stamp,
                            location: cleanRel,
                            before: `另有 ${extraCount} 处段落联动微调`,
                            after: summary,
                            reason,
                        });
                    }
                    finalContent = appendMarkdownRemark(content, remarkEntries);
                } else {
                    finalContent = appendMarkdownRemark(content, {
                        time: stamp,
                        location: options.location || cleanRel,
                        before: existed ? '正文内容与前版一致（空白或格式调整）' : '无',
                        after: summary,
                        reason,
                    });
                }
            }

            await fs.writeFile(absPath, finalContent, 'utf8');

            // 同步更新 book.json 的 updatedAt
            const metaPath = path.join(bookDir, 'book.json');
            if (await fs.pathExists(metaPath) && cleanRel !== 'book.json') {
                try {
                    const meta = await fs.readJson(metaPath);
                    meta.updatedAt = nowStamp();
                    await fs.writeJson(metaPath, meta, { spaces: 2 });
                } catch (_e) { /* ignore */ }
            }

            let logEntry = null;
            if (cleanRel !== USER_EDIT_LOG_FILE && cleanRel !== 'book.json') {
                const extraNote = extraCount > 0 ? `另有 ${extraCount} 处段落微调` : '';
                const detailParts = [
                    snapshotPath ? `已生成快照 ${snapshotPath}` : '',
                    extraNote,
                ].filter(Boolean);
                logEntry = await appendUserEditQueue(bookDir, {
                    filePath: cleanRel,
                    action: existed ? '修改文档' : '新建文档',
                    summary,
                    details: detailParts.join('；'),
                    changes,
                });
            }

            return {
                bookId: safeId,
                relPath: cleanRel,
                content: finalContent,
                snapshotPath,
                changes,
                logEntry,
            };
        });
    }

    async saveTimeline(bookId, rawTimeline, summary = '更新可视化分支时间线') {
        const { bookId: safeId, bookDir } = resolveBookDir(this.rootDir, bookId);
        return enqueueWrite(bookDir, async () => {
            const metaPath = path.join(bookDir, 'book.json');
            let bookTitle = safeId;
            if (await fs.pathExists(metaPath)) {
                try {
                    const meta = await fs.readJson(metaPath);
                    bookTitle = meta.title || safeId;
                    meta.updatedAt = nowStamp();
                    await fs.writeJson(metaPath, meta, { spaces: 2 });
                } catch (_e) { /* ignore */ }
            }

            const normalized = normalizeTimelineData(rawTimeline, bookTitle);
            const jsonPath = path.join(bookDir, TIMELINE_DATA_FILE);
            if (await fs.pathExists(jsonPath)) {
                const snapRel = `快照备份/03_时间线数据_${compactStamp()}.json`;
                const snapAbs = path.join(bookDir, snapRel);
                await fs.ensureDir(path.dirname(snapAbs));
                await fs.copy(jsonPath, snapAbs);
            }

            await fs.writeJson(jsonPath, normalized, { spaces: 2 });
            const mdText = renderTimelineMarkdown(normalized);
            await fs.writeFile(path.join(bookDir, TIMELINE_MD_FILE), mdText, 'utf8');

            const logEntry = await appendUserEditQueue(bookDir, {
                filePath: TIMELINE_DATA_FILE,
                action: '更新分支时间线',
                summary: summary || `共 ${normalized.nodes.length} 个节点 / ${normalized.branches.length} 条分支`,
                details: `已同步刷新 ${TIMELINE_MD_FILE}，请核对角色年龄行程与伏笔关联`,
            });

            return {
                bookId: safeId,
                timeline: normalized,
                markdown: mdText,
                logEntry,
            };
        });
    }

    async createCharacter(bookId, payload = {}) {
        const { bookDir } = resolveBookDir(this.rootDir, bookId);
        const charName = assertSafeNameSegment(payload.name || '', '角色名');
        const relPath = `角色档案/${charName}.md`;
        const { absPath } = resolveInsideBook(bookDir, relPath);
        if (await fs.pathExists(absPath)) {
            throw new Error(`角色档案《${charName}》已存在。`);
        }
        const md = buildCharacterMarkdown({
            name: charName,
            role: payload.role,
            faction: payload.faction,
            summary: payload.summary,
        });
        return this.saveBookFile(bookId, relPath, md, {
            appendRemark: false,
            summary: `新建角色档案「${charName}」（${payload.role || '重要角色'}）`,
        });
    }

    async createChapter(bookId, payload = {}) {
        const { bookDir } = resolveBookDir(this.rootDir, bookId);
        const chapterTitle = assertSafeNameSegment(payload.title || '', '章节标题');
        const volumeName = payload.volume ? assertSafeNameSegment(payload.volume, '分卷名') : '';
        const chapterRoot = path.join(bookDir, '正文');
        await fs.ensureDir(chapterRoot);
        const existingRes = await collectSubFiles(bookDir, '正文');
        const existingTextCount = existingRes.files.filter(f => /\.(md|txt)$/i.test(f.name)).length;
        const no = Number.isInteger(payload.chapterNo) && payload.chapterNo > 0
            ? payload.chapterNo
            : existingTextCount + 1;
        const padded = String(no).padStart(3, '0');
        const relPath = volumeName
            ? `正文/${volumeName}/第${padded}章_${chapterTitle}.md`
            : `正文/第${padded}章_${chapterTitle}.md`;
        const { absPath } = resolveInsideBook(bookDir, relPath);
        if (await fs.pathExists(absPath)) {
            throw new Error(`章节文件已存在：${relPath}`);
        }
        const now = nowStamp();
        const md = [
            `# 第${padded}章 ${chapterTitle}`,
            '',
            '（在此书写本章正文，保持短段落呼吸排版…）',
            '',
            '---',
            EDIT_MARKER_START,
            '## 修改备注',
            `- [${now}] 修改位置：新建章节 | 改动前：无 | 改动后：创建${volumeName ? `【${volumeName}】` : ''}第${padded}章 ${chapterTitle} | 原因：插件内新建章节`,
            '',
        ].join('\n');
        return this.saveBookFile(bookId, relPath, md, {
            appendRemark: false,
            summary: `新建${volumeName ? `${volumeName} · ` : ''}第${padded}章《${chapterTitle}》`,
        });
    }

    async updateBookMeta(bookId, patch = {}) {
        const { bookId: safeId, bookDir } = resolveBookDir(this.rootDir, bookId);
        return enqueueWrite(bookDir, async () => {
            const metaPath = path.join(bookDir, 'book.json');
            let meta = {};
            if (await fs.pathExists(metaPath)) {
                meta = await fs.readJson(metaPath);
            }
            const nextTheme = patch.coverTheme && COVER_THEMES[patch.coverTheme]
                ? patch.coverTheme
                : (meta.coverTheme || pickThemeByGenre(patch.genre || meta.genre));
            const next = {
                ...meta,
                id: safeId,
                title: patch.title ? String(patch.title).trim() : (meta.title || safeId),
                genre: patch.genre !== undefined ? String(patch.genre).trim() : (meta.genre || '仙侠玄幻'),
                author: patch.author !== undefined ? String(patch.author).trim() : (meta.author || '作者'),
                summary: patch.summary !== undefined ? String(patch.summary).trim() : (meta.summary || ''),
                status: patch.status !== undefined ? String(patch.status).trim() : (meta.status || '连载创作中'),
                coverTheme: nextTheme,
                palette: COVER_THEMES[nextTheme],
                createdAt: meta.createdAt || nowStamp(),
                updatedAt: nowStamp(),
            };
            await fs.writeJson(metaPath, next, { spaces: 2 });
            return this.summarizeBook(safeId);
        });
    }

    async setBookCover(bookId, payload = {}) {
        const { bookId: safeId, bookDir } = resolveBookDir(this.rootDir, bookId);
        if (!await fs.pathExists(bookDir)) throw new Error(`未找到小说仓库：${safeId}`);
        return enqueueWrite(bookDir, async () => {
            const metaPath = path.join(bookDir, 'book.json');
            let meta = {};
            if (await fs.pathExists(metaPath)) {
                try {
                    meta = await fs.readJson(metaPath);
                } catch (_e) {
                    meta = {};
                }
            }
            const stamp = nowStamp();
            let coverImage = meta.coverImage || null;
            if (payload.resetDefault) {
                coverImage = null;
            } else if (payload.coverDataUrl) {
                const { ext, buffer } = parseCoverDataUrl(payload.coverDataUrl);
                const relCover = `cover.${ext}`;
                const { absPath } = resolveInsideBook(bookDir, relCover);
                await fs.writeFile(absPath, buffer);
                coverImage = relCover;
            }
            const next = {
                ...meta,
                id: safeId,
                coverImage,
                coverUpdatedAt: compactStamp(),
                updatedAt: stamp,
            };
            await fs.writeJson(metaPath, next, { spaces: 2 });
            return this.summarizeBook(safeId);
        });
    }

    async listEditLogs(bookId) {
        const { bookDir } = resolveBookDir(this.rootDir, bookId);
        const logPath = path.join(bookDir, USER_EDIT_LOG_FILE);
        if (!await fs.pathExists(logPath)) return [];
        const md = await fs.readFile(logPath, 'utf8');
        return parseEditLogs(md).reverse();
    }

    async markEditLogsStatus(bookId, logIds = [], synced = true, note = '') {
        const { bookDir } = resolveBookDir(this.rootDir, bookId);
        const idSet = new Set((Array.isArray(logIds) ? logIds : []).map(String));
        return enqueueWrite(bookDir, async () => {
            const logPath = path.join(bookDir, USER_EDIT_LOG_FILE);
            if (!await fs.pathExists(logPath)) return [];
            const lines = (await fs.readFile(logPath, 'utf8')).split(/\r?\n/);
            const stamp = nowStamp();
            const targetTag = synced
                ? `[已由惊鸿整理同步 ${stamp}${note ? ` · ${note}` : ''}]`
                : '[待惊鸿整理]';
            const updated = lines.map(line => {
                const match = line.match(/^-\s*\[(?:待惊鸿整理|已由惊鸿整理同步[^\]]*)\]\s*`([^`]+)`(.*)$/);
                if (!match) return line;
                if (idSet.size > 0 && !idSet.has(match[1])) return line;
                return `- ${targetTag} \`${match[1]}\`${match[2]}`;
            });
            await fs.writeFile(logPath, updated.join('\n'), 'utf8');
            return this.listEditLogs(bookId);
        });
    }
}

module.exports = {
    NovelLibraryService,
    COVER_THEMES,
    DEFAULT_NOVEL_ROOT,
    EDIT_MARKER_START,
    USER_EDIT_LOG_FILE,
    TIMELINE_DATA_FILE,
    TIMELINE_MD_FILE,
    parseEditLogs,
    computeParagraphChanges,
    stripEditMarksSection,
    normalizeTimelineData,
    renderTimelineMarkdown,
};
