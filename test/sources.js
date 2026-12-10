#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, '..', 'index.js');
const root = mkdtempSync(path.join(os.tmpdir(), 'sessions-dual-source-'));
const claudeDir = path.join(root, 'claude');
const codexDir = path.join(root, 'codex');
const kimiDir = path.join(root, 'kimi');
const now = Date.now();
const iso = offset => new Date(now + offset).toISOString();
const md5 = value => createHash('md5').update(value).digest('hex');

const CLAUDE_ID = 'aaaaaaaa-1111-4222-8333-aaaaaaaaaaaa';
const CLAUDE_ONLY_ID = 'bbbbbbbb-1111-4222-8333-bbbbbbbbbbbb';
const CODEX_ID = '019f0000-1111-7222-8333-abcdefabcdef';
const CODEX_RESPONSE_ID = '019f0000-2222-7222-8333-bbbbbbbbbbbb';
const CODEX_ARCHIVE_ID = '019f0000-3333-7222-8333-cccccccccccc';
const PARENT_ID = '019f0000-9999-7222-8333-dddddddddddd';
const KIMI_ID = 'dddddddd-1111-4222-8333-dddddddddddd';
const KIMI_LEGACY_ID = 'eeeeeeee-1111-4222-8333-eeeeeeeeeeee';

function ensureDir(filePath) {
  mkdirSync(path.dirname(filePath), { recursive: true });
}

function writeJsonl(filePath, records, malformedTail = false) {
  ensureDir(filePath);
  const content = records.map(record => JSON.stringify(record)).join('\n') + (malformedTail ? '\n{"partial":' : '\n');
  writeFileSync(filePath, content);
  return filePath;
}

function touch(filePath, offset) {
  const date = new Date(now + offset);
  utimesSync(filePath, date, date);
}

function claudeMessage(type, text, offset, extra = {}) {
  return {
    type,
    cwd: extra.cwd || '/workspace/shared',
    timestamp: iso(offset),
    message: {
      role: type,
      model: type === 'assistant' ? (extra.model || 'claude-test') : undefined,
      content: extra.content || [{ type: 'text', text }]
    }
  };
}

function codexMeta(id, cwd, offset = -10_000) {
  return {
    type: 'session_meta',
    timestamp: iso(offset),
    payload: { id, session_id: id, cwd, timestamp: iso(offset), model_provider: 'openai' }
  };
}

function codexContext(cwd, offset = -9_000) {
  return { type: 'turn_context', timestamp: iso(offset), payload: { cwd, model: 'gpt-test' } };
}

function responseMessage(role, text, offset, content = null) {
  return {
    type: 'response_item',
    timestamp: iso(offset),
    payload: {
      type: 'message',
      role,
      content: content || [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }]
    }
  };
}

function eventMessage(role, text, offset) {
  return {
    type: 'event_msg',
    timestamp: iso(offset),
    payload: { type: role === 'assistant' ? 'agent_message' : 'user_message', message: text }
  };
}

function rolloutPath(id, name = 'active') {
  return path.join(codexDir, 'sessions', '2026', '07', '16', `rollout-2026-07-16T00-00-00-${name}-${id}.jsonl`);
}

const claudeMain = writeJsonl(
  path.join(claudeDir, 'projects', '-workspace-shared', `${CLAUDE_ID}.jsonl`),
  [
    claudeMessage('user', 'Claude alpha needle with literal [x].', -8_000),
    claudeMessage('assistant', 'Claude answer needle.', -7_900),
    claudeMessage('assistant', '', -7_800, {
      content: [{ type: 'tool_use', name: 'Read', input: { file: 'tool-only-claude' } }]
    }),
    claudeMessage('user', 'Claude second prompt.', -7_700),
    { type: 'summary', timestamp: iso(-7_600), summary: 'Claude compacted summary.' }
  ]
);
touch(claudeMain, -5_000);

const claudeOnly = writeJsonl(
  path.join(claudeDir, 'projects', '-workspace-claude-only', `${CLAUDE_ONLY_ID}.jsonl`),
  [
    claudeMessage('user', 'Claude-only project prompt.', -12_000, { cwd: '/workspace/claude-only' }),
    claudeMessage('assistant', 'Claude-only answer.', -11_900, { cwd: '/workspace/claude-only' })
  ]
);
touch(claudeOnly, -12_000);

writeJsonl(path.join(claudeDir, 'history.jsonl'), [
  { display: 'Claude history needle', timestamp: iso(-4_000), project: '/workspace/shared' }
]);

const codexMain = writeJsonl(rolloutPath(CODEX_ID), [
  codexMeta(CODEX_ID, '/workspace/shared'),
  codexContext('/workspace/shared'),
  responseMessage('developer', 'developer secret needle', -8_900),
  responseMessage('user', '<environment_context>internal environment needle</environment_context>', -8_850),
  responseMessage('user', '<turn_aborted>internal abort needle</turn_aborted>', -8_825),
  eventMessage('user', '<turn_aborted>internal event abort needle</turn_aborted>', -8_810),
  responseMessage('user', 'Codex unique needle with literal [x].', -8_800),
  eventMessage('user', 'Codex unique needle with literal [x].', -8_799),
  eventMessage('assistant', 'Codex answer needle.', -8_700),
  responseMessage('assistant', 'Codex answer needle.', -8_699),
  {
    type: 'response_item',
    timestamp: iso(-8_600),
    payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"tool secret needle"}', call_id: 'call-1' }
  },
  {
    type: 'response_item',
    timestamp: iso(-8_500),
    payload: { type: 'function_call_output', call_id: 'call-1', output: 'tool output secret needle' }
  },
  responseMessage('user', 'Response-only needle.', -8_400),
  eventMessage('assistant', 'Event-only needle.', -8_300),
  responseMessage('user', 'Repeat prompt.', -8_200),
  eventMessage('user', 'Repeat prompt.', -8_199),
  eventMessage('assistant', 'Spacer response.', -8_100),
  responseMessage('user', 'Repeat prompt.', -8_000),
  eventMessage('user', 'Repeat prompt.', -7_999),
  responseMessage('user', 'Image plus text needle.', -7_900, [
    { type: 'input_text', text: 'Image plus text needle.' },
    { type: 'input_image', image_url: 'data:image/png;base64,AA==' }
  ]),
  eventMessage('user', 'Image plus text needle.', -7_899),
  { type: 'response_item', timestamp: iso(-7_800), payload: { type: 'reasoning', encrypted_content: 'ignore-me' } }
], true);
touch(codexMain, -1_000);

const responseOnly = writeJsonl(rolloutPath(CODEX_RESPONSE_ID, 'child'), [
  codexMeta(PARENT_ID, '/wrong-parent', -15_000),
  codexMeta(CODEX_RESPONSE_ID, '/workspace/codex-only', -14_900),
  codexContext('/workspace/codex-only', -14_800),
  responseMessage('user', 'Legacy response-only prompt.', -14_700),
  responseMessage('assistant', 'Legacy response-only answer.', -14_600)
]);
touch(responseOnly, -2_000);

const archive = writeJsonl(
  path.join(codexDir, 'archived_sessions', `rollout-2026-07-15T00-00-00-${CODEX_ARCHIVE_ID}.jsonl`),
  [
    codexMeta(CODEX_ARCHIVE_ID, '/workspace/archive', -20_000),
    codexContext('/workspace/archive', -19_900),
    eventMessage('user', 'Archived Codex needle.', -19_800),
    eventMessage('assistant', 'Archived answer.', -19_700)
  ]
);
touch(archive, -3_000);

const olderDuplicate = writeJsonl(
  path.join(codexDir, 'archived_sessions', `rollout-2026-07-14T00-00-00-${CODEX_RESPONSE_ID}.jsonl`),
  [
    codexMeta(CODEX_RESPONSE_ID, '/wrong-duplicate', -30_000),
    eventMessage('user', 'Older duplicate must not win.', -29_000)
  ]
);
touch(olderDuplicate, 500);

const collision = writeJsonl(rolloutPath(CLAUDE_ID, 'collision'), [
  codexMeta(CLAUDE_ID, '/workspace/collision', -25_000),
  codexContext('/workspace/collision', -24_900),
  eventMessage('user', 'Cross-source collision prompt.', -24_800)
]);
touch(collision, -4_000);

writeFileSync(path.join(codexDir, 'sessions', 'ignored.jsonl.tmp'), '{"ignored":true}\n');
writeJsonl(path.join(codexDir, 'history.jsonl'), [
  { session_id: CODEX_ID, text: 'Codex history needle', ts: Math.floor((now - 2_000) / 1000) },
  { session_id: CODEX_RESPONSE_ID, text: 'Legacy history needle', ts: Math.floor((now - 6_000) / 1000) }
]);

// --- Kimi fixtures ---
// Modern layout: sessions/wd_<slug>_<hash>/session_<uuid>/{state.json,agents/main/wire.jsonl}
// Legacy layout: sessions/<md5(workdir)>/<uuid>/context.jsonl with project
// resolution through kimi.json work_dirs, falling back to the system prompt.

function kimiWireAppend(text, offset, kind = 'user') {
  return {
    type: 'context.append_message',
    message: { role: 'user', content: [{ type: 'text', text }], toolCalls: [], origin: { kind } },
    time: now + offset
  };
}

function kimiLoop(event, offset) {
  return { type: 'context.append_loop_event', event, time: now + offset };
}

const kimiModernDir = path.join(kimiDir, 'sessions', 'wd_shared_aabbccddeeff', `session_${KIMI_ID}`);
ensureDir(path.join(kimiModernDir, 'state.json'));
writeFileSync(
  path.join(kimiModernDir, 'state.json'),
  JSON.stringify({
    createdAt: iso(-9_000),
    updatedAt: iso(-1_000),
    title: 'Kimi unique needle',
    cwd: '/workspace/shared',
    agents: { main: { homedir: path.join(kimiModernDir, 'agents', 'main'), type: 'main' } }
  }) + '\n'
);
const kimiMain = writeJsonl(path.join(kimiModernDir, 'agents', 'main', 'wire.jsonl'), [
  { type: 'metadata', protocol_version: '1.4', created_at: now - 9_000 },
  { type: 'llm.request', kind: 'loop', provider: 'kimi', model: 'kimi-test', time: now - 8_900 },
  kimiWireAppend('<system-reminder>injected internal needle</system-reminder>', -8_850, 'injection'),
  kimiWireAppend('Kimi unique needle with literal [x].', -8_800),
  kimiLoop({ type: 'step.begin', turnId: '0', step: 1 }, -8_700),
  kimiLoop({ type: 'content.part', part: { type: 'think', think: 'kimi thinking secret needle' } }, -8_690),
  kimiLoop({ type: 'content.part', part: { type: 'text', text: 'Kimi answer needle.' } }, -8_680),
  kimiLoop({ type: 'tool.call', name: 'Shell', args: { command: 'kimi tool secret needle' } }, -8_670),
  kimiLoop({ type: 'tool.result', result: { output: 'kimi tool output secret needle' } }, -8_660),
  kimiLoop({ type: 'step.end', finishReason: 'tool_use' }, -8_650),
  kimiWireAppend('Kimi second prompt.', -8_600),
  kimiLoop({ type: 'step.begin', turnId: '1', step: 1 }, -8_500),
  kimiLoop({ type: 'content.part', part: { type: 'text', text: 'Second kimi answer.' } }, -8_490),
  kimiLoop({ type: 'step.end', finishReason: 'stop' }, -8_480)
]);
touch(kimiMain, -1_000);

ensureDir(path.join(kimiDir, 'kimi.json'));
writeFileSync(
  path.join(kimiDir, 'kimi.json'),
  JSON.stringify({ work_dirs: [{ path: '/workspace/kimi-legacy', kaos: 'local', last_session_id: null }] }) + '\n'
);

const kimiLegacy = writeJsonl(
  path.join(kimiDir, 'sessions', md5('/workspace/kimi-legacy'), KIMI_LEGACY_ID, 'context.jsonl'),
  [
    { role: '_system_prompt', content: 'You are Kimi Code CLI. The current working directory is `/workspace/kimi-legacy`. system prompt secret needle' },
    { role: '_checkpoint', id: 0 },
    { role: 'user', content: 'Kimi legacy needle prompt.' },
    {
      role: 'assistant',
      content: [
        { type: 'think', think: 'legacy thinking secret needle' },
        { type: 'text', text: 'Kimi legacy answer.' }
      ],
      tool_calls: [{ type: 'function', id: 'tool_1', function: { name: 'Read', arguments: '{"file":"legacy tool secret needle"}' } }]
    },
    { role: 'tool', content: [{ type: 'text', text: 'legacy tool output secret needle' }], tool_call_id: 'tool_1' },
    { role: '_usage', token_count: 10 },
    { role: 'user', content: 'Legacy second prompt.' },
    { role: 'assistant', content: [{ type: 'text', text: 'Legacy second answer.' }] }
  ]
);
touch(kimiLegacy, -2_000);

const kimiCollision = writeJsonl(
  path.join(kimiDir, 'sessions', md5('/workspace/collision'), CLAUDE_ID, 'context.jsonl'),
  [
    { role: '_system_prompt', content: 'You are Kimi Code CLI. The current working directory is `/workspace/collision`.' },
    { role: 'user', content: 'Kimi collision prompt.' }
  ]
);
touch(kimiCollision, -4_000);

writeJsonl(path.join(kimiDir, 'user-history', `${md5('/workspace/shared')}.jsonl`), [
  { content: 'Kimi history needle' },
  { content: '/model' }
]);

const cleanEnv = { ...process.env };
for (const key of Object.keys(cleanEnv)) {
  if (key.startsWith('SESSIONS_') || key.startsWith('CLAUDE') || key === 'CODEX_HOME' || key === 'KIMI_CODE_HOME' || key === 'GEMINI_CLI_HOME' || key === 'ELASTICSEARCH_URL') delete cleanEnv[key];
}

const baseEnv = {
  ...cleanEnv,
  NO_COLOR: '1',
  TZ: 'UTC',
  SESSIONS_CLAUDE_DIR: claudeDir,
  SESSIONS_CODEX_DIR: codexDir,
  SESSIONS_KIMI_DIR: kimiDir,
  SESSIONS_GEMINI_DIR: path.join(root, 'empty-gemini'),
  // These tests cover the file-scan search, whatever the developer has configured.
  SESSIONS_SEARCH_BACKEND: 'local'
};

function invoke(args, env = baseEnv) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env, timeout: 30_000 });
}

function run(args, env = baseEnv) {
  const result = invoke(args, env);
  assert.equal(result.status, 0, `command failed: ${args.join(' ')}\n${result.stderr}`);
  return result.stdout;
}

function json(args, env = baseEnv) {
  return JSON.parse(run([...args, '--json'], env));
}

function fails(args, pattern) {
  const result = invoke(args);
  assert.notEqual(result.status, 0, `command unexpectedly succeeded: ${args.join(' ')}`);
  assert.match(result.stderr, pattern);
}

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  \x1b[32m\u2713\x1b[0m ${name}`);
  } catch (error) {
    failed++;
    console.log(`  \x1b[31m\u2717\x1b[0m ${name}`);
    console.log(`    ${error.message}`);
  }
}

console.log('\ndual-source fixtures');

test('help advertises Claude, Codex, Kimi, and Gemini CLI', () => {
  assert.match(run(['--help']), /Claude Code, Codex, Kimi, and Gemini CLI/);
  assert.match(run(['list', '--help']), /--source/);
});

test('default list includes all sources', () => {
  const data = json(['list', '--limit', '20']);
  assert.deepEqual(new Set(data.map(item => item.source)), new Set(['claude', 'codex', 'kimi']));
});

test('source filters isolate Claude, Codex, and Kimi', () => {
  assert(json(['list', '--source', 'claude', '--limit', '20']).every(item => item.source === 'claude'));
  assert(json(['list', '--source', 'codex', '--limit', '20']).every(item => item.source === 'codex'));
  assert(json(['list', '--source', 'kimi', '--limit', '20']).every(item => item.source === 'kimi'));
});

test('list is globally sorted and respects limit', () => {
  const data = json(['list', '--limit', '2']);
  assert.equal(data.length, 2);
  assert(data[0].modifiedAt >= data[1].modifiedAt);
});

test('Codex list extracts model and real first prompt', () => {
  const item = json(['list', '--source', 'codex', '--project', '/workspace/shared', '--limit', '5'])
    .find(session => session.sessionId === CODEX_ID);
  assert.equal(item.model, 'gpt-test');
  assert.equal(item.firstPrompt, 'Codex unique needle with literal [x].');
  assert(!item.firstPrompt.includes('environment_context'));
});

test('Codex full counts deduplicate paired messages', () => {
  const item = json(['list', '--source', 'codex', '--project', '/workspace/shared', '--full', '--limit', '5'])
    .find(session => session.sessionId === CODEX_ID);
  assert.equal(item.userCount, 5);
  assert.equal(item.assistantCount, 4);
  assert.equal(item.messageCount, 9);
});

test('project filter is case-insensitive for Codex', () => {
  const data = json(['list', '--source', 'codex', '--project', '/WORKSPACE/CODEX-ONLY', '--limit', '10']);
  assert.equal(data.length, 1);
  assert.equal(data[0].sessionId, CODEX_RESPONSE_ID);
});

test('canonical child metadata beats copied parent metadata', () => {
  const item = json(['list', '--source', 'codex', '--limit', '20']).find(session => session.sessionId === CODEX_RESPONSE_ID);
  assert.equal(item.project, '/workspace/codex-only');
});

test('active and archived Codex sessions are discovered', () => {
  const ids = new Set(json(['list', '--source', 'codex', '--limit', '20']).map(item => item.sessionId));
  assert(ids.has(CODEX_ID));
  assert(ids.has(CODEX_ARCHIVE_ID));
});

test('active session wins over newer archived duplicate', () => {
  const matches = json(['list', '--source', 'codex', '--limit', '20']).filter(item => item.sessionId === CODEX_RESPONSE_ID);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].project, '/workspace/codex-only');
});

test('projects merges a shared path across sources', () => {
  const project = json(['projects']).find(item => item.path === '/workspace/shared');
  assert.equal(project.source, 'all');
  assert.equal(project.sources.claude, 1);
  assert.equal(project.sources.codex, 1);
  assert.equal(project.sources.kimi, 1);
});

test('projects source filter reports only that source', () => {
  const data = json(['projects', '--source', 'codex']);
  assert(data.every(project => project.source === 'codex'));
  assert(data.some(project => project.path === '/workspace/archive'));
});

test('show resolves a Codex short prefix', () => {
  const shortId = json(['list', '--source', 'codex', '--project', '/workspace/shared', '--limit', '5'])
    .find(item => item.sessionId === CODEX_ID).shortId;
  const messages = json(['show', shortId, '--source', 'codex']);
  assert(messages.length > 0);
  assert(messages.every(message => message.source === 'codex'));
});

test('show removes internal, developer, reasoning, and tool outputs', () => {
  const text = JSON.stringify(json(['show', CODEX_ID, '--source', 'codex']));
  assert(!text.includes('environment needle'));
  assert(!text.includes('abort needle'));
  assert(!text.includes('developer secret'));
  assert(!text.includes('tool output secret'));
  assert(!text.includes('encrypted_content'));
});

test('show retains response-only and event-only messages', () => {
  const text = JSON.stringify(json(['show', CODEX_ID, '--source', 'codex']));
  assert(text.includes('Response-only needle.'));
  assert(text.includes('Event-only needle.'));
});

test('show collapses adjacent duplicates but retains later repeats', () => {
  const messages = json(['show', CODEX_ID, '--source', 'codex']);
  const texts = messages.flatMap(message => message.message?.content || []).map(block => block.text).filter(Boolean);
  assert.equal(texts.filter(text => text === 'Codex unique needle with literal [x].').length, 1);
  assert.equal(texts.filter(text => text === 'Repeat prompt.').length, 2);
});

test('show human output labels Codex and displays tools', () => {
  const out = run(['show', CODEX_ID, '--source', 'codex']);
  assert.match(out, /Source: codex/);
  assert.match(out, /Codex/);
  assert.match(out, /exec_command/);
});

test('show --no-tools removes tool calls', () => {
  const out = run(['show', CODEX_ID, '--source', 'codex', '--no-tools']);
  assert(!out.includes('exec_command'));
  assert(out.includes('Codex answer needle.'));
});

test('show --assistant-only contains only text assistants', () => {
  const messages = json(['show', CODEX_ID, '--source', 'codex', '--assistant-only']);
  assert(messages.every(message => message.type === 'assistant'));
  assert(messages.every(message => message.message.content.some(block => block.type === 'text')));
});

test('show offset and limit apply after role filtering', () => {
  const messages = json(['show', CODEX_ID, '--source', 'codex', '--user-only', '--offset', '1', '--limit', '2']);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].message.content[0].text, 'Response-only needle.');
});

test('search finds a Codex paired message exactly once', () => {
  const data = json(['search', 'Codex unique needle', '--source', 'codex', '--limit', '20', '--per-session', '5']);
  const own = data.filter(item => item.sessionId === CODEX_ID);
  assert.equal(own.length, 1);
  assert.equal(own[0].matchesInSession, 1);
});

test('search supports literal regex punctuation', () => {
  const data = json(['search', '[x]', '--limit', '20']);
  assert.deepEqual(new Set(data.map(item => item.source)), new Set(['claude', 'codex', 'kimi']));
});

test('search finds response-only and event-only messages', () => {
  assert.equal(json(['search', 'Response-only needle', '--source', 'codex']).length, 1);
  assert.equal(json(['search', 'Event-only needle', '--source', 'codex']).length, 1);
});

test('search excludes internal, developer, reasoning, and tool output text', () => {
  for (const query of ['environment needle', 'abort needle', 'developer secret', 'tool output secret', 'ignore-me']) {
    assert.equal(json(['search', query, '--source', 'codex', '--literal']).length, 0, query);
    // A search that loosens to the closest matches still never shows them.
    const loosened = JSON.stringify(json(['search', query, '--source', 'codex', '--per-session', '5']));
    for (const hidden of ['internal environment needle', 'internal abort needle', 'developer secret needle', 'tool output secret needle']) {
      assert(!loosened.includes(hidden), `${query} exposed "${hidden}"`);
    }
  }
});

test('search context is normalized', () => {
  const [match] = json(['search', 'Response-only needle', '--source', 'codex', '-C', '1']);
  assert(Array.isArray(match.contextMessages));
  assert(match.contextMessages.length > 0);
});

test('search project filter and future date return no false positives', () => {
  assert.equal(json(['search', 'needle', '--source', 'codex', '--project', '/missing']).length, 0);
  const future = new Date(now + 86_400_000).toISOString().slice(0, 10);
  assert.equal(json(['search', 'needle', '--source', 'codex', '--since', future]).length, 0);
});

test('Codex text export uses CODEX labels', () => {
  const out = run(['export', CODEX_ID, '--source', 'codex', '--format', 'text']);
  assert.match(out, /\[CODEX/);
  assert(!out.includes('[CLAUDE'));
});

test('Codex markdown export identifies its source', () => {
  const out = run(['export', CODEX_ID, '--source', 'codex', '--format', 'md']);
  assert.match(out, /\*\*Source:\*\* codex/);
  assert.match(out, /\*\*Codex\*\*/);
});

test('Codex JSON export is normalized and deduplicated', () => {
  const messages = JSON.parse(run(['export', CODEX_ID, '--source', 'codex', '--format', 'json']));
  const text = JSON.stringify(messages);
  assert.equal((text.match(/Codex unique needle/g) || []).length, 1);
  assert(messages.every(message => message.source === 'codex'));
});

test('export writes to a requested file', () => {
  const output = path.join(root, 'export.md');
  run(['export', CODEX_RESPONSE_ID, '--source', 'codex', '--output', output]);
  assert.match(readFileSync(output, 'utf8'), /Legacy response-only prompt/);
});

test('Codex history converts epoch seconds and joins project metadata', () => {
  const [entry] = json(['history', '--source', 'codex', '--limit', '1']);
  assert.equal(entry.source, 'codex');
  assert.equal(entry.projectPath, '/workspace/shared');
  assert.match(entry.timestamp, /^\d{4}-\d{2}-\d{2}T/);
});

test('history supports source, project, and text filtering', () => {
  const data = json(['history', '--source', 'codex', '--project', '/workspace/codex-only', '--search', 'Legacy']);
  assert.equal(data.length, 1);
  assert.equal(data[0].sessionId, CODEX_RESPONSE_ID);
});

test('mixed history is globally sorted', () => {
  const data = json(['history', '--limit', '10']);
  assert.deepEqual(new Set(data.map(entry => entry.source)), new Set(['claude', 'codex', 'kimi']));
  // Kimi user-history carries no timestamps; those entries sort last as 0.
  const times = data.map(entry => (entry.timestamp ? new Date(entry.timestamp).getTime() : 0));
  assert.deepEqual(times, [...times].sort((a, b) => b - a));
});

test('recap returns Codex prompts, counts, and source', () => {
  const recap = json(['recap', '--source', 'codex', '--project', '/workspace/shared', '--days', '30', '--limit', '5'])
    .find(item => item.sessionId === CODEX_ID);
  assert.equal(recap.source, 'codex');
  assert.equal(recap.userCount, 5);
  assert.equal(recap.prompts[0].text, 'Codex unique needle with literal [x].');
});

test('activity returns all sources and supports project filtering', () => {
  const data = json(['activity', '--project', '/workspace/shared', '--days', '30', '--limit', '10']);
  assert.deepEqual(new Set(data.map(item => item.source)), new Set(['claude', 'codex', 'kimi']));
  assert(data.every(item => item.project === '/workspace/shared'));
});

test('qualified IDs resolve a cross-source full-ID collision', () => {
  const messages = json(['show', `claude:${CLAUDE_ID}`]);
  assert(messages.every(message => message.source === 'claude'));
  const codexMessages = json(['show', `codex:${CLAUDE_ID}`]);
  assert(codexMessages.every(message => message.source === 'codex'));
  const kimiMessages = json(['show', `kimi:${CLAUDE_ID}`]);
  assert(kimiMessages.every(message => message.source === 'kimi'));
});

test('unqualified cross-source collision errors instead of guessing', () => {
  fails(['show', CLAUDE_ID], /Ambiguous session ID/);
});

test('invalid source, ID, format, and role combination fail clearly', () => {
  fails(['list', '--source', 'other'], /source must be one of/);
  fails(['show', 'missing-id'], /Session not found/);
  fails(['export', CODEX_ID, '--source', 'codex', '--format', 'xml'], /Unsupported format/);
  fails(['show', CODEX_ID, '--source', 'codex', '--user-only', '--assistant-only'], /cannot be used together/);
});

test('all JSON commands return arrays against empty roots', () => {
  const emptyRoot = path.join(root, 'empty');
  const emptyEnv = {
    ...baseEnv,
    SESSIONS_CLAUDE_DIR: path.join(emptyRoot, 'claude'),
    SESSIONS_CODEX_DIR: path.join(emptyRoot, 'codex'),
    SESSIONS_KIMI_DIR: path.join(emptyRoot, 'kimi'),
    SESSIONS_GEMINI_DIR: path.join(emptyRoot, 'gemini')
  };
  for (const args of [
    ['list'], ['projects'], ['search', 'needle'], ['history'], ['recap'], ['activity']
  ]) {
    assert.deepEqual(json(args, emptyEnv), [], args[0]);
  }
});

test('malformed trailing JSONL and ignored temp files do not break discovery', () => {
  const data = json(['list', '--source', 'codex', '--limit', '50']);
  assert(data.some(item => item.sessionId === CODEX_ID));
  assert(!data.some(item => item.filePath.endsWith('.tmp')));
});

console.log('\nkimi source');

test('list discovers modern and legacy Kimi sessions with their projects', () => {
  const data = json(['list', '--source', 'kimi', '--limit', '20']);
  const modern = data.find(item => item.sessionId === KIMI_ID);
  const legacy = data.find(item => item.sessionId === KIMI_LEGACY_ID);
  assert(modern, 'modern session discovered');
  assert(legacy, 'legacy session discovered');
  assert.equal(modern.project, '/workspace/shared');
  assert.equal(modern.title, 'Kimi unique needle');
  assert.equal(modern.startedAt, iso(-9_000));
  assert.equal(modern.archived, false);
  assert.equal(modern.format, 'wire');
  assert.equal(legacy.project, '/workspace/kimi-legacy');
  assert.equal(legacy.format, 'context');
});

test('modern Kimi list extracts model and real first prompt', () => {
  const item = json(['list', '--source', 'kimi', '--project', '/workspace/shared', '--limit', '5'])
    .find(session => session.sessionId === KIMI_ID);
  assert.equal(item.model, 'kimi-test');
  assert.equal(item.firstPrompt, 'Kimi unique needle with literal [x].');
  assert(!item.firstPrompt.includes('system-reminder'));
});

test('Kimi full counts group streamed loop events into one message per step', () => {
  const item = json(['list', '--source', 'kimi', '--project', '/workspace/shared', '--full', '--limit', '5'])
    .find(session => session.sessionId === KIMI_ID);
  assert.equal(item.userCount, 2);
  assert.equal(item.assistantCount, 2);
  assert.equal(item.messageCount, 4);
});

test('Kimi project filter matches modern bucket names', () => {
  const data = json(['list', '--source', 'kimi', '--project', 'wd_shared', '--limit', '10']);
  assert.equal(data.length, 1);
  assert.equal(data[0].sessionId, KIMI_ID);
});

test('Kimi projects reports modern and legacy project paths', () => {
  const data = json(['projects', '--source', 'kimi']);
  assert(data.every(project => project.source === 'kimi'));
  const paths = data.map(project => project.path);
  assert(paths.includes('/workspace/shared'));
  assert(paths.includes('/workspace/kimi-legacy'));
});

test('modern Kimi show skips injections and tool results but renders tool calls', () => {
  const out = run(['show', KIMI_ID, '--source', 'kimi']);
  assert.match(out, /Source: kimi/);
  assert.match(out, /Kimi/);
  assert.match(out, /Shell/);
  assert(out.includes('Kimi answer needle.'));
  assert(!out.includes('injected internal needle'));
  assert(!out.includes('kimi tool output secret needle'));
});

test('modern Kimi show --no-tools hides tool calls but keeps text', () => {
  const out = run(['show', KIMI_ID, '--source', 'kimi', '--no-tools']);
  assert(!out.includes('Shell'));
  assert(out.includes('Kimi answer needle.'));
});

test('modern Kimi show --assistant-only contains only text assistants', () => {
  const messages = json(['show', KIMI_ID, '--source', 'kimi', '--assistant-only']);
  assert(messages.length > 0);
  assert(messages.every(message => message.type === 'assistant'));
  assert(messages.every(message => message.message.content.some(block => block.type === 'text')));
});

test('modern Kimi search finds text but not injections, thinking, or tool internals', () => {
  assert.equal(json(['search', 'Kimi answer needle', '--source', 'kimi']).length, 1);
  for (const query of ['injected internal needle', 'kimi thinking secret', 'kimi tool output secret', 'kimi tool secret']) {
    assert.equal(json(['search', query, '--source', 'kimi', '--literal']).length, 0, query);
    const loosened = JSON.stringify(json(['search', query, '--source', 'kimi', '--per-session', '5']));
    for (const hidden of ['injected internal needle', 'kimi thinking secret needle', 'kimi tool output secret needle']) {
      assert(!loosened.includes(hidden), `${query} exposed "${hidden}"`);
    }
  }
  // What a tool was asked to do is searchable once message text has no match.
  const [viaTool] = json(['search', 'kimi tool secret', '--source', 'kimi']);
  assert.equal(viaTool.matchMode, 'tools');
  assert.deepEqual(viaTool.tools, ['Shell']);
  assert.match(viaTool.snippets.join(' '), /kimi tool secret needle/);
  const shown = JSON.stringify(json(['show', KIMI_ID, '--source', 'kimi']));
  assert(!shown.includes('kimi thinking secret needle'), 'thinking stays out of --json output');
});

test('modern Kimi messages carry timestamps from the wire log', () => {
  const [match] = json(['search', 'Kimi second prompt', '--source', 'kimi']);
  assert(match.timestamp, 'has timestamp');
  assert(!Number.isNaN(new Date(match.timestamp).getTime()), 'timestamp parses');
});

test('legacy Kimi session parses context records and skips internal roles', () => {
  const item = json(['list', '--source', 'kimi', '--project', '/workspace/kimi-legacy', '--full', '--limit', '5'])
    .find(session => session.sessionId === KIMI_LEGACY_ID);
  assert.equal(item.firstPrompt, 'Kimi legacy needle prompt.');
  assert.equal(item.userCount, 2);
  assert.equal(item.assistantCount, 2);

  const out = run(['show', KIMI_LEGACY_ID, '--source', 'kimi']);
  assert(out.includes('Kimi legacy answer.'));
  assert.match(out, /Read/);
  assert(!out.includes('legacy tool output secret needle'));
  assert(!out.includes('system prompt secret needle'));

  assert.equal(json(['search', 'legacy thinking secret', '--source', 'kimi', '--literal']).length, 0);
  assert.equal(json(['search', 'legacy tool secret', '--source', 'kimi', '--literal']).length, 0);
  assert.equal(json(['search', 'Kimi legacy answer', '--source', 'kimi']).length, 1);
  const shown = JSON.stringify(json(['show', KIMI_LEGACY_ID, '--source', 'kimi']));
  assert(!shown.includes('legacy thinking secret needle'), 'thinking stays out of --json output');
});

test('legacy Kimi project falls back to the system prompt when unmapped', () => {
  const item = json(['list', '--source', 'kimi', '--limit', '20'])
    .find(session => session.sessionId === CLAUDE_ID);
  assert.equal(item.project, '/workspace/collision');
});

test('Kimi exports label their source', () => {
  const md = run(['export', KIMI_ID, '--source', 'kimi', '--format', 'md']);
  assert.match(md, /\*\*Source:\*\* kimi/);
  assert.match(md, /\*\*Kimi\*\*/);
  const text = run(['export', KIMI_ID, '--source', 'kimi', '--format', 'text']);
  assert.match(text, /\[KIMI/);
  assert(!text.includes('[CLAUDE'));
});

test('Kimi history resolves project paths from session workDirs', () => {
  const data = json(['history', '--source', 'kimi', '--search', 'Kimi history needle']);
  assert.equal(data.length, 1);
  assert.equal(data[0].source, 'kimi');
  assert.equal(data[0].projectPath, '/workspace/shared');
  assert.equal(data[0].display, 'Kimi history needle');
});

test('recap returns Kimi prompts, counts, and source', () => {
  const recap = json(['recap', '--source', 'kimi', '--project', '/workspace/shared', '--days', '30', '--limit', '5'])
    .find(item => item.sessionId === KIMI_ID);
  assert.equal(recap.source, 'kimi');
  assert.equal(recap.userCount, 2);
  assert.equal(recap.prompts[0].text, 'Kimi unique needle with literal [x].');
});

// Desktop response-item format, with no CLI global history for the chat.
const desktopDir = path.join(root, 'desktop-codex');
const desktopId = '01a11729-ee11-7092-ab2a-f216334a366a';
const desktopEnv = { ...baseEnv, SESSIONS_CODEX_DIR: desktopDir };
const desktopFile = path.join(desktopDir, 'sessions', '2026', '10', '07', `rollout-2026-10-07T12-19-46-${desktopId}.jsonl`);
writeJsonl(desktopFile, [
  codexMeta(desktopId, '/workspace/desktop'),
  responseMessage('user', '<environment_context>internal desktop environment</environment_context>', -9_900),
  responseMessage('user', '<external_codex_apps_open_page>{"page_id":null}</external_codex_apps_open_page>', -9_800),
  responseMessage('user', '<external_codex_apps_selected_page_part_1_of_1>internal desktop snapshot</external_codex_apps_selected_page_part_1_of_1>', -9_750),
  responseMessage('user', '<recommended_plugins>internal desktop plugins</recommended_plugins>', -9_700),
  codexContext('/workspace/desktop'),
  responseMessage('user', 'Desktop prompt needle.', -8_000),
  { type: 'event_msg', timestamp: iso(-8_000), payload: { type: 'item_completed', item: { type: 'userMessage', content: [{ type: 'text', text: 'Desktop prompt needle.' }] } } },
  responseMessage('assistant', 'Desktop answer needle.', -7_000),
  { type: 'response_item', timestamp: iso(-6_000), payload: { type: 'custom_tool_call', name: 'functions.exec', input: 'text(await tools.example({}));', call_id: 'desktop-call' } },
  { type: 'response_item', timestamp: iso(-5_000), payload: { type: 'custom_tool_call_output', call_id: 'desktop-call', output: 'desktop tool output secret' } },
  responseMessage('user', 'Desktop prompt needle.', -4_000),
  responseMessage('user', '<send_user_message_question_reply>Keep this user reply</send_user_message_question_reply>', -3_000),
  responseMessage('user', 'Discuss <recommended_plugins> in documentation.', -2_000)
], true);

test('desktop list uses the real prompt and show preserves custom tool calls', () => {
  const [session] = json(['list', '--source', 'codex', '--full'], desktopEnv);
  assert.equal(session.firstPrompt, 'Desktop prompt needle.');
  assert.equal(session.model, 'gpt-test');
  assert.equal(session.userCount, 4);
  const shown = json(['show', desktopId, '--source', 'codex'], desktopEnv);
  assert(shown.some(message => message.message.content.some(block => block.type === 'tool_use' && block.name === 'functions.exec')));
  assert(!JSON.stringify(shown).includes('desktop tool output secret'));
});

test('desktop context stays out of search and all export formats', () => {
  assert.equal(json(['search', 'external_codex_apps_open_page', '--source', 'codex', '--literal'], desktopEnv).length, 0);
  assert.equal(json(['search', 'internal desktop snapshot', '--source', 'codex', '--literal'], desktopEnv).length, 0);
  assert.equal(json(['search', 'internal desktop plugins', '--source', 'codex', '--literal'], desktopEnv).length, 0);
  const [desktopHit] = json(['search', 'Desktop prompt needle', '--source', 'codex'], desktopEnv);
  assert.equal(desktopHit.matchesInSession, 2);
  assert.equal(json(['search', 'Desktop prompt needle', '--source', 'codex', '--per-session', '5'], desktopEnv).length, 2);
  for (const format of ['md', 'text', 'json']) {
    const out = run(['export', desktopId, '--source', 'codex', '--format', format], desktopEnv);
    assert(out.includes('Desktop answer needle.'));
    assert(out.includes('Keep this user reply'));
    assert(out.includes('Discuss <recommended_plugins>'));
    assert(!out.includes('external_codex_apps_open_page'));
    assert(!out.includes('internal desktop plugins'));
  }
});

test('desktop history works without history.jsonl and retains repeated prompts', () => {
  const entries = json(['history', '--source', 'codex', '--project', '/workspace/desktop'], desktopEnv);
  assert.equal(entries.length, 4);
  const repeats = entries.filter(entry => entry.display === 'Desktop prompt needle.');
  assert.equal(repeats.length, 2);
  assert.equal(repeats[0].timestamp, iso(-4_000));
  assert.equal(repeats[1].timestamp, iso(-8_000));
  assert(entries.every(entry => entry.sessionId === desktopId));
  assert.equal(json(['history', '--source', 'codex', '--search', 'answer'], desktopEnv).length, 0);
});

test('desktop history supplements a CLI history file without duplicating CLI sessions', () => {
  writeJsonl(path.join(desktopDir, 'history.jsonl'), [
    { session_id: 'cli-only', text: 'CLI history prompt', ts: Math.floor(now / 1000) }
  ]);
  const entries = json(['history', '--source', 'codex'], desktopEnv);
  assert.equal(entries.length, 5);
  assert.equal(entries[0].display, 'CLI history prompt');
  writeJsonl(path.join(desktopDir, 'history.jsonl'), [
    { session_id: desktopId, text: 'Desktop prompt needle.', ts: Math.floor(now / 1000) }
  ]);
  const authoritative = json(['history', '--source', 'codex'], desktopEnv);
  assert.equal(authoritative.length, 1);
  assert.equal(authoritative[0].projectPath, '/workspace/desktop');
});

test('CODEX_HOME works and SESSIONS_CODEX_DIR takes precedence', () => {
  const env = { ...desktopEnv, CODEX_HOME: desktopDir };
  delete env.SESSIONS_CODEX_DIR;
  assert.equal(json(['list', '--source', 'codex'], env)[0].sessionId, desktopId);
  env.SESSIONS_CODEX_DIR = path.join(root, 'missing-codex');
  assert.deepEqual(json(['list', '--source', 'codex'], env), []);
});

console.log('\nClaude prompts typed while the agent was working');
const queuedDir = path.join(root, 'claude-queued');
const QUEUED_ID = 'cccccccc-1111-4222-8333-cccccccccccc';
const queuedCommand = (attachment, offset) => ({
  type: 'attachment',
  cwd: '/workspace/queued',
  timestamp: iso(offset),
  renderedRole: 'system',
  attachment: { type: 'queued_command', timestamp: iso(offset), ...attachment }
});
writeJsonl(path.join(queuedDir, 'projects', '-workspace-queued', `${QUEUED_ID}.jsonl`), [
  claudeMessage('user', 'Opening prompt.', -3_000, { cwd: '/workspace/queued' }),
  claudeMessage('assistant', 'Working on it.', -2_900, { cwd: '/workspace/queued' }),
  queuedCommand({ commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'Queued midturn needle as a string.' }, -2_800),
  queuedCommand({ commandMode: 'task-notification', origin: { kind: 'task-notification' }, prompt: '<task-notification>background needle</task-notification>' }, -2_700),
  queuedCommand({ commandMode: 'prompt', origin: { kind: 'human' }, prompt: [{ type: 'image', source: {} }, { type: 'text', text: 'Queued midturn needle as blocks.' }] }, -2_600),
  queuedCommand({ commandMode: 'prompt', prompt: 'Queued midturn needle without an origin.' }, -2_500),
  queuedCommand({ commandMode: 'prompt', origin: { kind: 'human' }, prompt: [{ type: 'image', source: {} }] }, -2_400),
  { type: 'attachment', timestamp: iso(-2_300), attachment: { type: 'environment', prompt: 'Queued midturn needle that is not a command.' } },
  claudeMessage('assistant', 'Done.', -2_200, { cwd: '/workspace/queued' })
]);
const queuedEnv = { ...baseEnv, SESSIONS_CLAUDE_DIR: queuedDir, SESSIONS_CODEX_DIR: path.join(root, 'none'), SESSIONS_KIMI_DIR: path.join(root, 'none'), SESSIONS_GEMINI_DIR: path.join(root, 'none') };

test('queued prompts are read as user messages, in order', () => {
  const messages = json(['show', QUEUED_ID], queuedEnv);
  assert.deepEqual(messages.map(m => [m.type, m.message.content.find(block => block.type === 'text').text]), [
    ['user', 'Opening prompt.'],
    ['assistant', 'Working on it.'],
    ['user', 'Queued midturn needle as a string.'],
    ['user', 'Queued midturn needle as blocks.'],
    ['user', 'Queued midturn needle without an origin.'],
    ['assistant', 'Done.']
  ]);
  assert.equal(messages[2].queued, true);
  assert.equal(messages[2].timestamp, iso(-2_800));
  assert.equal(messages[0].queued, undefined);
});

test('queued prompts are searchable and counted, notifications are not', () => {
  const hits = json(['search', 'midturn needle', '--per-session', '5'], queuedEnv);
  assert.equal(hits.length, 3);
  assert.equal(hits.every(hit => hit.type === 'user'), true);
  assert.equal(json(['search', 'background needle', '--literal'], queuedEnv).length, 0);
  const [session] = json(['list', '--full'], queuedEnv);
  assert.equal(session.userCount, 4);
  assert.equal(session.assistantCount, 2);
  assert.match(run(['show', QUEUED_ID, '--user-only'], queuedEnv), /Queued midturn needle as blocks\./);
  assert.match(run(['export', QUEUED_ID, '-f', 'text'], queuedEnv), /\[YOU\][^\n]*\nQueued midturn needle as a string\./);
  assert.equal(json(['recap', '--days', '1'], queuedEnv)[0].prompts.length, 4);
});

console.log('\ngemini source');

const geminiDir = path.join(root, 'gemini');
const GEMINI_ID = '11223344-1111-4222-8333-112233445566';
const GEMINI_LEGACY_ID = '55667788-1111-4222-8333-556677889900';
const sha256 = value => createHash('sha256').update(value).digest('hex');

mkdirSync(geminiDir, { recursive: true });
writeFileSync(path.join(geminiDir, 'projects.json'), JSON.stringify({
  projects: {
    '/workspace/shared': 'shared',
    '/workspace/gemini-legacy': 'gemini-legacy'
  }
}));
// Modern JSONL session with .project_root, <session_context>, duplicate id updates,
// toolCalls + $patch functionCall (should not duplicate tool_use), pure functionResponse user turn,
// $rewindTo truncation, malformed trailing line, and $set summary title.
mkdirSync(path.join(geminiDir, 'tmp', 'shared', 'chats'), { recursive: true });
writeFileSync(path.join(geminiDir, 'tmp', 'shared', '.project_root'), '/workspace/shared\n');
const geminiMain = writeJsonl(
  path.join(geminiDir, 'tmp', 'shared', 'chats', `session-2026-12-10T12-00-${GEMINI_ID.slice(0, 8)}.jsonl`),
  [
    { sessionId: GEMINI_ID, projectHash: sha256('/workspace/shared'), startTime: iso(-9_000), lastUpdated: iso(-9_000), kind: 'main' },
    { id: 'u0', timestamp: iso(-8_900), type: 'user', content: [{ text: '<session_context>\nGemini bootstrap context should stay hidden.\n</session_context>' }] },
    { id: 'u1', timestamp: iso(-8_800), type: 'user', content: [{ text: 'Check Gemini deploy checklist.' }] },
    { id: 'g1', timestamp: iso(-8_700), type: 'gemini', model: 'gemini-4-neon', content: '' },
    { id: 'g1', timestamp: iso(-8_650), type: 'gemini', model: 'gemini-4-neon', content: '', toolCalls: [{ id: 'tc1', name: 'run_shell_command', args: { command: 'npm run deploy-check' }, status: 'scheduled' }] },
    { id: 'g1', timestamp: iso(-8_600), type: 'gemini', model: 'gemini-4-neon', content: 'Running deploy verification.', toolCalls: [{ id: 'tc1', name: 'run_shell_command', args: { command: 'npm run deploy-check' }, status: 'success', result: [{ functionResponse: { response: { output: 'ok' } } }] }] },
    { $patch: { updates: [{ id: 'g1', content: [{ text: 'Running deploy verification.' }, { functionCall: { name: 'run_shell_command', args: { command: 'npm run deploy-check' } } }] }] } },
    { id: 'u-tool', timestamp: iso(-8_550), type: 'user', content: [{ functionResponse: { id: 'tc1', name: 'run_shell_command', response: { output: 'tool output only' } } }] },
    { $patch: { updates: [{ id: 'u-tool', content: [{ functionResponse: { id: 'tc1', name: 'run_shell_command', response: { output: 'tool output only' } } }, { text: '[Binary content omitted from previous turn to conserve memory]' }] }] } },
    { id: 'info1', timestamp: iso(-8_520), type: 'info', content: 'Status banner ignored' },
    { id: 'u-rewound', timestamp: iso(-8_500), type: 'user', content: [{ text: 'Rewound prompt that must vanish.' }] },
    { id: 'g-rewound', timestamp: iso(-8_450), type: 'gemini', model: 'gemini-4-neon', content: 'Rewound reply.' },
    { $rewindTo: 'u-rewound' },
    { id: 'u2', timestamp: iso(-8_400), type: 'user', content: [{ text: 'Confirm gemini needle in final reply.' }] },
    { id: 'g2', timestamp: iso(-8_300), type: 'gemini', model: 'gemini-4-neon', content: 'Confirmed gemini needle is ready.' },
    { $set: { summary: 'Gemini deploy checklist verification' } }
  ],
  true
);
touch(geminiMain, -1_500);

// Legacy .json session under a SHA-256 hash folder resolved through projects.json.
const legacyHash = sha256('/workspace/gemini-legacy');
mkdirSync(path.join(geminiDir, 'tmp', legacyHash, 'chats'), { recursive: true });
const geminiLegacy = path.join(geminiDir, 'tmp', legacyHash, 'chats', `session-2026-05-01T10-00-${GEMINI_LEGACY_ID.slice(0, 8)}.json`);
writeFileSync(geminiLegacy, JSON.stringify({
  sessionId: GEMINI_LEGACY_ID,
  projectHash: legacyHash,
  startTime: iso(-20_000),
  lastUpdated: iso(-19_000),
  summary: 'Legacy Gemini JSON session',
  messages: [
    { id: 'lu1', timestamp: iso(-19_500), type: 'user', content: 'Read legacy gemini json format.' },
    { id: 'lg1', timestamp: iso(-19_000), type: 'gemini', model: 'gemini-2.5-pro', content: 'Legacy json transcript loaded.' }
  ]
}));
touch(geminiLegacy, -6_000);

// Prompt history in logs.json.
writeFileSync(path.join(geminiDir, 'tmp', 'shared', 'logs.json'), JSON.stringify([
  { sessionId: GEMINI_ID, messageId: 0, type: 'user', message: '<session_context>\nIgnored history bootstrap\n</session_context>', timestamp: iso(-8_900) },
  { sessionId: GEMINI_ID, messageId: 1, type: 'user', message: 'Gemini history needle prompt', timestamp: iso(-8_800) }
]));

const geminiEnv = { ...baseEnv, SESSIONS_GEMINI_DIR: geminiDir };

test('list discovers modern JSONL and legacy JSON Gemini sessions with resolved projects and titles', () => {
  const data = json(['list', '--source', 'gemini', '--full', '--limit', '20'], geminiEnv);
  assert.equal(data.length, 2);
  const modern = data.find(item => item.sessionId === GEMINI_ID);
  const legacy = data.find(item => item.sessionId === GEMINI_LEGACY_ID);
  assert(modern);
  assert.equal(modern.source, 'gemini');
  assert.equal(modern.shortId, GEMINI_ID.replace(/-/g, '').slice(0, 8));
  assert.equal(modern.project, '/workspace/shared');
  assert.equal(modern.title, 'Gemini deploy checklist verification');
  assert.equal(modern.named, true);
  assert.equal(modern.firstPrompt, 'Check Gemini deploy checklist.');
  assert.equal(modern.model, 'gemini-4-neon');
  assert.equal(modern.userCount, 2);
  assert.equal(modern.assistantCount, 2);
  assert(legacy);
  assert.equal(legacy.project, '/workspace/gemini-legacy');
  assert.equal(legacy.title, 'Legacy Gemini JSON session');
  assert.equal(legacy.firstPrompt, 'Read legacy gemini json format.');
  assert.equal(legacy.model, 'gemini-2.5-pro');
});

test('show replays Gemini JSONL updates, patches, rewinds, and filters internal turns', () => {
  const messages = json(['show', `gemini:${GEMINI_ID}`], geminiEnv);
  assert.equal(messages.length, 4);
  assert.deepEqual(messages.map(m => m.type), ['user', 'assistant', 'user', 'assistant']);
  const toolBlocks = messages[1].message.content.filter(b => b.type === 'tool_use');
  assert.equal(toolBlocks.length, 1, 'toolCalls + patched functionCall should not duplicate tool_use');
  assert.equal(toolBlocks[0].name, 'run_shell_command');
  assert.equal(toolBlocks[0].input.command, 'npm run deploy-check');
  const allText = JSON.stringify(messages);
  assert.equal(allText.includes('Gemini bootstrap context'), false);
  assert.equal(allText.includes('Rewound prompt'), false);
  assert.equal(allText.includes('tool output only'), false);
  assert.match(run(['show', GEMINI_ID], geminiEnv), /Title: Gemini deploy checklist verification/);
  assert.match(run(['show', GEMINI_ID], geminiEnv), /Gemini \(gemini-4-neon\)/);
});

test('search finds Gemini messages, tool calls, and titles while skipping rewound/bootstrap text', () => {
  const msgHits = json(['search', 'gemini needle', '--source', 'gemini'], geminiEnv);
  assert.equal(msgHits.length, 1);
  assert.equal(msgHits[0].sessionId, GEMINI_ID);

  const toolHits = json(['search', 'deploy-check', '--source', 'gemini', '--tools'], geminiEnv);
  assert.equal(toolHits.length, 1);
  assert.equal(toolHits[0].sessionId, GEMINI_ID);

  const titleHits = json(['search', 'checklist verification', '--source', 'gemini'], geminiEnv);
  assert.equal(titleHits.length, 1);
  assert.equal(titleHits[0].type, 'title');
  assert.equal(titleHits[0].title, 'Gemini deploy checklist verification');

  assert.equal(json(['search', 'Rewound prompt', '--source', 'gemini', '--literal'], geminiEnv).length, 0);
  assert.equal(json(['search', 'Gemini bootstrap context', '--source', 'gemini', '--literal'], geminiEnv).length, 0);
});

test('projects, history, recap, activity, export, and GEMINI_CLI_HOME work for Gemini', () => {
  const shared = json(['projects'], geminiEnv).find(p => p.path === '/workspace/shared');
  assert(shared);
  assert.equal(shared.sources.gemini, 1);
  assert.equal(shared.sources.claude, 1);

  const hist = json(['history', '--source', 'gemini'], geminiEnv);
  assert.equal(hist.length, 1);
  assert.equal(hist[0].display, 'Gemini history needle prompt');
  assert.equal(hist[0].projectPath, '/workspace/shared');

  const recap = json(['recap', '--source', 'gemini', '--days', '1'], geminiEnv);
  assert(recap.some(item => item.sessionId === GEMINI_ID && item.prompts.length === 2));

  const activity = json(['activity', '--source', 'gemini', '--days', '1'], geminiEnv);
  assert(activity.some(item => item.project === '/workspace/shared'));

  assert.match(run(['export', `gemini:${GEMINI_ID}`, '-f', 'text'], geminiEnv), /\[GEMINI \(gemini-4-neon\)\]/);

  // GEMINI_CLI_HOME points to the parent directory containing .gemini, and SESSIONS_GEMINI_DIR takes precedence.
  const cliHomeRoot = path.join(root, 'gemini-cli-home');
  const cliHomeBucket = path.join(cliHomeRoot, '.gemini', 'tmp', 'home-proj', 'chats');
  mkdirSync(cliHomeBucket, { recursive: true });
  writeFileSync(path.join(cliHomeRoot, '.gemini', 'tmp', 'home-proj', '.project_root'), '/workspace/from-cli-home\n');
  writeJsonl(path.join(cliHomeBucket, 'session-2026-12-10T12-05-abcdef01.jsonl'), [
    { sessionId: 'abcdef01-1111-4222-8333-abcdef012345', projectHash: 'h', startTime: iso(-1_000), lastUpdated: iso(-1_000), kind: 'main' },
    { id: 'u1', timestamp: iso(-900), type: 'user', content: [{ text: 'Loaded via GEMINI_CLI_HOME.' }] }
  ]);
  const homeEnv = { ...baseEnv, GEMINI_CLI_HOME: cliHomeRoot };
  delete homeEnv.SESSIONS_GEMINI_DIR;
  assert.equal(json(['list', '--source', 'gemini'], homeEnv)[0].project, '/workspace/from-cli-home');
  homeEnv.SESSIONS_GEMINI_DIR = path.join(root, 'missing-gemini');
  assert.deepEqual(json(['list', '--source', 'gemini'], homeEnv), []);
});

test('Gemini result-only toolCalls patches keep recorded calls, corrupt legacy JSON never throws, and mid-file summaries are found', () => {
  const edgeRoot = path.join(root, 'gemini-edge');
  const patchId = '22334455-1111-4222-8333-223344556677';
  const midSummaryId = '33445566-1111-4222-8333-334455667788';
  const unmappedDir = path.join(edgeRoot, 'tmp', 'unmapped-bucket', 'chats');
  mkdirSync(unmappedDir, { recursive: true });
  // Corrupt legacy .json in a bucket with no .project_root or projects.json entry.
  writeFileSync(path.join(unmappedDir, 'session-2026-05-01T00-00-broken99.json'), '{truncated');

  // Tool-only Gemini message with two recorded calls and a result-only $patch for one.
  writeJsonl(path.join(unmappedDir, `session-2026-12-10T12-10-${patchId.slice(0, 8)}.jsonl`), [
    { sessionId: patchId, projectHash: 'h', startTime: iso(-4_000), lastUpdated: iso(-3_000), kind: 'main' },
    { id: 'u1', timestamp: iso(-3_900), type: 'user', content: [{ text: 'Run checks.' }] },
    {
      id: 'g1',
      timestamp: iso(-3_800),
      type: 'gemini',
      model: 'gemini-4-neon',
      content: '',
      toolCalls: [
        { id: 'tc1', name: 'run_shell_command', args: { command: 'npm run lint-alpha' }, status: 'scheduled' },
        { id: 'tc2', name: 'read_file', args: { file_path: 'src/beta.js' }, status: 'scheduled' }
      ]
    },
    { $patch: { updates: [{ id: 'g1', toolCalls: [{ id: 'tc1', result: [{ functionResponse: { response: { output: 'ok' } } }] }] }] } }
  ]);

  // Mid-file $set.summary sitting more than 64 KiB from both start and end,
  // with a >16 KiB header line and a single multi-chunk (>192 KiB) record.
  const pad = 'x'.repeat(24_000);
  const bigLine = 'b'.repeat(200_000);
  const manyDirs = Array.from({ length: 80 }, (_, idx) => `/workspace/long-project-directory-path-${String(idx).padStart(3, '0')}/${'sub/'.repeat(60)}app`);
  writeJsonl(path.join(unmappedDir, `session-2026-12-10T12-11-${midSummaryId.slice(0, 8)}.jsonl`), [
    { sessionId: midSummaryId, projectHash: 'h', startTime: iso(-5_000), lastUpdated: iso(-2_000), kind: 'main', directories: manyDirs },
    { id: 'u0', timestamp: iso(-4_900), type: 'user', content: [{ text: `Opening ${pad}` }] },
    { id: 'g0', timestamp: iso(-4_800), type: 'gemini', model: 'gemini-4-neon', content: `Reply ${pad}` },
    { id: 'u1', timestamp: iso(-4_700), type: 'user', content: [{ text: `Middle ${pad}` }] },
    { $set: { summary: 'Midfile summary beyond sixty-four kilobytes' } },
    { id: 'g1', timestamp: iso(-4_600), type: 'gemini', model: 'gemini-4-neon', content: `BigRecord ${bigLine}` }
  ]);

  // A $set.summary line split directly across the 64 KiB chunk boundary from the end.
  const splitSummaryId = '44556677-1111-4222-8333-445566778899';
  const splitLine = JSON.stringify({ $set: { summary: 'Boundary split summary title' } });
  const tailTarget = 65_536 - Math.floor(splitLine.length / 2);
  const fillerMsg = JSON.stringify({ id: 'g-tail', timestamp: iso(-4_200), type: 'gemini', model: 'gemini-4-neon', content: 'z'.repeat(tailTarget) });
  const splitRecords = [
    JSON.stringify({ sessionId: splitSummaryId, projectHash: 'h', startTime: iso(-5_000), lastUpdated: iso(-2_000), kind: 'main' }),
    JSON.stringify({ id: 'u0', timestamp: iso(-4_900), type: 'user', content: [{ text: 'Split test prompt.' }] }),
    splitLine,
    fillerMsg
  ];
  writeFileSync(
    path.join(unmappedDir, `session-2026-12-10T12-12-${splitSummaryId.slice(0, 8)}.jsonl`),
    splitRecords.join('\n') + '\n'
  );

  const edgeEnv = { ...baseEnv, SESSIONS_GEMINI_DIR: edgeRoot };
  const listed = json(['list', '--source', 'gemini'], edgeEnv);
  assert.equal(listed.some(s => s.sessionId === patchId), true);
  const mid = listed.find(s => s.sessionId === midSummaryId);
  assert(mid);
  assert.equal(mid.title, 'Midfile summary beyond sixty-four kilobytes');
  assert.equal(json(['search', 'sixty-four kilobytes', '--source', 'gemini'], edgeEnv)[0].type, 'title');
  const split = listed.find(s => s.sessionId === splitSummaryId);
  assert(split);
  assert.equal(split.title, 'Boundary split summary title');

  const msgs = json(['show', `gemini:${patchId}`], edgeEnv);
  const tools = msgs[1].message.content.filter(b => b.type === 'tool_use');
  assert.deepEqual(tools.map(t => t.name), ['run_shell_command', 'read_file']);
  assert.equal(tools[0].input.command, 'npm run lint-alpha');
  assert.equal(tools[1].input.file_path, 'src/beta.js');
  assert.equal(json(['search', 'lint-alpha', '--source', 'gemini', '--tools'], edgeEnv)[0].sessionId, patchId);
  assert.equal(json(['search', 'src/beta.js', '--source', 'gemini', '--tools'], edgeEnv)[0].sessionId, patchId);
});

rmSync(root, { recursive: true, force: true });
const color = failed ? 31 : 32;
console.log(`\n\x1b[${color}m${passed} passed, ${failed} failed\x1b[0m\n`);
process.exit(failed ? 1 : 0);
