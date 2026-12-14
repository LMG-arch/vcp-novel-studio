'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function walkFiles(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkFiles(full, out);
        else out.push(full);
    }
    return out;
}

test('核心文件齐备且所有 JSON 配置模板语法合法', () => {
    const required = [
        'README.md',
        'LICENSE',
        '.gitignore',
        'package.json',
        'vcpchat/HOST_INTEGRATION_GUIDE.md',
        'vcpchat/host-integration.patch',
        'vcpchat/Novelmodules/novel.html',
        'vcpchat/Novelmodules/novel.css',
        'vcpchat/Novelmodules/novel.js',
        'vcpchat/modules/services/novelLibraryService.js',
        'vcpchat/modules/services/novelAgentChatService.js',
        'vcpchat/modules/ipc/novelHandlers.js',
        'vcpchat/preloads/api/novel.js',
        'vcpchat/tests/novel-library.test.js',
        'vcptoolbox-agent-template/Agent/Jinghong.txt',
        'vcptoolbox-agent-template/agent_map.example.json',
        'vcptoolbox-agent-template/Plugin/AgentAssistant/config.example.json',
    ];
    for (const rel of required) {
        assert.ok(fs.existsSync(path.join(ROOT, rel)), `缺少必需文件: ${rel}`);
    }

    for (const jsonRel of [
        'package.json',
        'vcptoolbox-agent-template/agent_map.example.json',
        'vcptoolbox-agent-template/Plugin/AgentAssistant/config.example.json',
    ]) {
        const raw = fs.readFileSync(path.join(ROOT, jsonRel), 'utf8');
        assert.doesNotThrow(() => JSON.parse(raw), `${jsonRel} 不是合法 JSON`);
    }
});

test('所有 JS 文件均通过 Node 语法解析', () => {
    const jsFiles = [
        'vcpchat/Novelmodules/novel.js',
        'vcpchat/modules/services/novelLibraryService.js',
        'vcpchat/modules/services/novelAgentChatService.js',
        'vcpchat/modules/ipc/novelHandlers.js',
        'vcpchat/preloads/api/novel.js',
        'vcpchat/tests/novel-library.test.js',
    ];
    for (const rel of jsFiles) {
        execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
    }
});

test('公开仓库已严格过滤敏感密钥、真实配置及私人称呼/数据', () => {
    const forbiddenPatterns = [
        { name: 'OpenAI/Proxy Key', re: /\bsk-[A-Za-z0-9_-]{16,}/ },
        { name: 'Google AI Key', re: /\bAIza[0-9A-Za-z_-]{20,}/ },
        { name: 'GitHub Token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
        { name: 'Windows 用户目录明文', re: /C:\\Users\\Admin|C:\/Users\/Admin/i },
        { name: '私人称呼未脱敏', re: /小李/ },
        { name: '真实 settings.json 内含密钥配置', re: /"vcpApiKey"\s*:\s*"[^"]+"/ },
    ];
    const files = walkFiles(ROOT).filter(f => path.basename(f) !== 'repo-integrity.test.js');
    for (const abs of files) {
        const content = fs.readFileSync(abs, 'utf8');
        const rel = path.relative(ROOT, abs);
        for (const rule of forbiddenPatterns) {
            assert.equal(rule.re.test(content), false, `敏感信息拦截命中 [${rule.name}] 于 ${rel}`);
        }
        assert.ok(!/\.bak|settings\.json$|config\.env$/i.test(rel), `不应存在敏感配置文件: ${rel}`);
    }
});
