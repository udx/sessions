// Sessions and prompt history of Gemini CLI.
//
// Gemini CLI keeps its runtime data under ~/.gemini (or $GEMINI_CLI_HOME/.gemini):
//   projects.json                       { projects: { "<path>": "<slug>" } }
//   tmp/<bucket>/.project_root          exact project root path
//   tmp/<bucket>/logs.json              user prompt history for that project
//   tmp/<bucket>/chats/session-*.jsonl  append-only session transcripts
//   tmp/<bucket>/chats/session-*.json   legacy whole-file session transcripts
//   tmp/<bucket>/chats/<parent>/<id>.jsonl  subagent transcripts
//
// Append-only JSONL files start with a header record and then append messages
// (sometimes writing the same message id multiple times as a turn progresses),
// metadata updates ($set), message patches ($patch), and rewinds ($rewindTo).

import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const SUMMARY_WINDOW = 64 * 1024;
const SUMMARY_NEEDLE = Buffer.from('"summary"');
const HEADER_READ_BYTES = 16 * 1024;
const OMITTED_BINARY_PLACEHOLDER = '[Binary content omitted from previous turn to conserve memory]';
// Cache summary lookups (including missing summaries) by path, mtime, and size
// so long-running dashboard refreshes do not rescan unchanged transcripts.
const summaryCache = new Map();

export function geminiDir(env = process.env, home = os.homedir()) {
  if (env.SESSIONS_GEMINI_DIR) return env.SESSIONS_GEMINI_DIR;
  return path.join(env.GEMINI_CLI_HOME || home, '.gemini');
}

function sha256hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

// Gemini CLI injects a full <session_context> block as the first user message
// of every interactive session, may wrap hook output in <hook_context>, and
// replaces pruned binary attachments with a fixed placeholder string.
// Stripping these keeps listings, search, and recaps focused on what the user
// actually asked.
export function isInternalGeminiUserText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return true;
  if (trimmed === OMITTED_BINARY_PLACEHOLDER) return true;
  return /^<(session_context|hook_context)>[\s\S]*<\/\1>$/.test(trimmed);
}

async function readProjectsMap(root) {
  const bySlug = new Map();
  const byHash = new Map();
  try {
    const data = JSON.parse(await fs.readFile(path.join(root, 'projects.json'), 'utf8'));
    const entries = data && typeof data.projects === 'object' && !Array.isArray(data.projects)
      ? Object.entries(data.projects)
      : [];
    for (const [projectPath, slug] of entries) {
      if (typeof projectPath !== 'string' || !projectPath.trim()) continue;
      if (typeof slug === 'string' && slug.trim() && !bySlug.has(slug)) {
        bySlug.set(slug, projectPath);
      }
      byHash.set(sha256hex(projectPath), projectPath);
    }
  } catch {}
  return { bySlug, byHash };
}

async function readProjectRootFile(filePath) {
  try {
    const raw = (await fs.readFile(filePath, 'utf8')).trim();
    return raw || null;
  } catch {
    return null;
  }
}

export async function resolveGeminiProject(root, bucket, projectsMap) {
  const fromTmp = await readProjectRootFile(path.join(root, 'tmp', bucket, '.project_root'));
  if (fromTmp) return fromTmp;
  if (projectsMap.bySlug.has(bucket)) return projectsMap.bySlug.get(bucket);
  const fromHistory = await readProjectRootFile(path.join(root, 'history', bucket, '.project_root'));
  if (fromHistory) return fromHistory;
  if (projectsMap.byHash.has(bucket)) return projectsMap.byHash.get(bucket);
  return null;
}

const isAbsent = error => error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

const MAX_HEADER_BYTES = 2 * 1024 * 1024;

async function readFirstJsonLine(filePath, noteUnreadable) {
  let handle;
  try {
    handle = await fs.open(filePath, 'r');
  } catch (error) {
    if (!isAbsent(error)) {
      noteUnreadable?.(filePath, error.code || error.message);
      return { unreadable: true, corrupt: false, record: null };
    }
    return { unreadable: false, corrupt: false, record: null };
  }
  try {
    const buf = Buffer.allocUnsafe(HEADER_READ_BYTES);
    const chunks = [];
    let total = 0;
    let offset = 0;
    let foundNl = false;
    while (total < MAX_HEADER_BYTES) {
      const { bytesRead } = await handle.read(buf, 0, HEADER_READ_BYTES, offset);
      if (bytesRead === 0) break;
      const nl = buf.indexOf(10);
      if (nl !== -1 && nl < bytesRead) {
        chunks.push(Buffer.from(buf.subarray(0, nl)));
        foundNl = true;
        break;
      }
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
      total += bytesRead;
      offset += bytesRead;
    }
    if (chunks.length === 0) return { unreadable: false, corrupt: false, record: null };
    if (!foundNl && total >= MAX_HEADER_BYTES) {
      noteUnreadable?.(filePath, 'header exceeds 2 MiB');
      return { unreadable: true, corrupt: false, record: null };
    }
    const first = Buffer.concat(chunks).toString('utf8').trim();
    if (!first) return { unreadable: false, corrupt: false, record: null };
    try {
      return { unreadable: false, corrupt: false, record: JSON.parse(first) };
    } catch {
      return { unreadable: false, corrupt: true, record: null };
    }
  } catch (error) {
    if (!isAbsent(error)) {
      noteUnreadable?.(filePath, error.code || error.message);
      return { unreadable: true, corrupt: false, record: null };
    }
    return { unreadable: false, corrupt: false, record: null };
  } finally {
    await handle.close().catch(() => {});
  }
}

// Extracts the latest non-empty summary from a chunk of a JSONL transcript.
function latestSummaryInBuffer(buffer, length) {
  let before = length;
  while (before > 0) {
    const at = buffer.lastIndexOf(SUMMARY_NEEDLE, before - 1);
    if (at === -1) return null;
    const lineStart = buffer.lastIndexOf(10, at) + 1;
    const newline = buffer.indexOf(10, at);
    const lineEnd = newline === -1 || newline > length ? length : newline;
    try {
      const record = JSON.parse(buffer.toString('utf8', lineStart, lineEnd));
      const summary = typeof record?.$set?.summary === 'string'
        ? record.$set.summary
        : typeof record?.summary === 'string'
          ? record.summary
          : null;
      const cleaned = summary ? summary.replace(/\s+/g, ' ').trim() : '';
      if (cleaned) return cleaned;
    } catch {}
    before = lineStart;
  }
  return null;
}

const MAX_SUMMARY_LINE_BYTES = 256 * 1024;

// Scans backwards through a JSONL file in O(n) time without recopying large
// multi-chunk lines (such as inline screenshots), reading a boundary-spanning
// line once by offset only when it fits within MAX_SUMMARY_LINE_BYTES.
async function geminiJsonlSummary(filePath, size, mtimeMs = null) {
  if (!size) return null;
  if (mtimeMs !== null) {
    const cached = summaryCache.get(filePath);
    if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.summary;
  }
  let handle;
  try {
    handle = await fs.open(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const chunkSize = SUMMARY_WINDOW;
    const buf = Buffer.allocUnsafe(chunkSize);
    let end = size;
    let boundaryLineEnd = size;

    const inspectRange = async (from, to) => {
      const len = to - from;
      if (len <= 0 || len > MAX_SUMMARY_LINE_BYTES) return null;
      const lineBuf = Buffer.allocUnsafe(len);
      const { bytesRead } = await handle.read(lineBuf, 0, len, from);
      return bytesRead > 0 ? latestSummaryInBuffer(lineBuf, bytesRead) : null;
    };

    let result = null;
    while (end > 0) {
      const start = Math.max(0, end - chunkSize);
      const toRead = end - start;
      const { bytesRead } = await handle.read(buf, 0, toRead, start);
      if (bytesRead === 0) break;

      const lastNl = buf.lastIndexOf(10, bytesRead - 1);
      if (lastNl === -1) {
        // Still inside a single long line spanning this chunk.
        if (start === 0) {
          result = await inspectRange(0, boundaryLineEnd);
          if (result) break;
        }
        end = start;
        continue;
      }

      // The line ending at boundaryLineEnd starts right after lastNl.
      const tailLineStart = start + lastNl + 1;
      if (boundaryLineEnd > tailLineStart) {
        if (boundaryLineEnd <= end) {
          result = latestSummaryInBuffer(buf.subarray(lastNl + 1, boundaryLineEnd - start), boundaryLineEnd - tailLineStart);
        } else {
          result = await inspectRange(tailLineStart, boundaryLineEnd);
        }
        if (result) break;
      }

      // Inspect all complete lines strictly inside this chunk (between firstNl and lastNl).
      const firstNl = buf.indexOf(10);
      if (firstNl < lastNl) {
        const innerStart = start === 0 ? 0 : firstNl + 1;
        result = latestSummaryInBuffer(buf.subarray(innerStart, lastNl), lastNl - innerStart);
        if (result) break;
      } else if (start === 0 && lastNl > 0) {
        result = latestSummaryInBuffer(buf.subarray(0, lastNl), lastNl);
        if (result) break;
      }

      // Any prefix before firstNl continues into the previous chunk (ending at start + firstNl).
      boundaryLineEnd = start + firstNl;
      end = start;
    }
    if (mtimeMs !== null) summaryCache.set(filePath, { mtimeMs, size, summary: result });
    return result;
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => {});
  }
}

const EMPTY_HEADER = { sessionId: null, startedAt: null, title: null, kind: null, directories: [], unreadable: false, corrupt: false };

async function readGeminiDescriptorHeader(filePath, format, size, mtimeMs, wantName, noteUnreadable) {
  if (format === 'json') {
    let raw;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (error) {
      if (!isAbsent(error)) {
        noteUnreadable?.(filePath, error.code || error.message);
        return { ...EMPTY_HEADER, unreadable: true };
      }
      return { ...EMPTY_HEADER };
    }
    try {
      const doc = JSON.parse(raw);
      if (!doc || typeof doc !== 'object') return { ...EMPTY_HEADER, corrupt: true };
      return {
        sessionId: typeof doc.sessionId === 'string' && doc.sessionId.trim() ? doc.sessionId.trim() : null,
        startedAt: typeof doc.startTime === 'string' ? doc.startTime : null,
        title: wantName && typeof doc.summary === 'string' && doc.summary.trim() ? doc.summary.replace(/\s+/g, ' ').trim() : null,
        kind: typeof doc.kind === 'string' ? doc.kind : null,
        directories: Array.isArray(doc.directories) ? doc.directories.filter(d => typeof d === 'string' && d.trim()) : [],
        unreadable: false,
        corrupt: false
      };
    } catch {
      return { ...EMPTY_HEADER, corrupt: true };
    }
  }
  const { unreadable, corrupt, record: head } = await readFirstJsonLine(filePath, noteUnreadable);
  if (unreadable) return { ...EMPTY_HEADER, unreadable: true };
  if (corrupt) return { ...EMPTY_HEADER, corrupt: true };
  const isHeader = head && typeof head === 'object' && typeof head.sessionId === 'string';
  let title = wantName && isHeader && typeof head.summary === 'string' && head.summary.trim()
    ? head.summary.replace(/\s+/g, ' ').trim()
    : null;
  if (wantName) {
    const tailTitle = await geminiJsonlSummary(filePath, size, mtimeMs);
    if (tailTitle) title = tailTitle;
  }
  return {
    sessionId: isHeader && head.sessionId.trim() ? head.sessionId.trim() : null,
    startedAt: isHeader && typeof head.startTime === 'string' ? head.startTime : null,
    title,
    kind: isHeader && typeof head.kind === 'string' ? head.kind : null,
    directories: isHeader && Array.isArray(head.directories)
      ? head.directories.filter(d => typeof d === 'string' && d.trim())
      : [],
    unreadable: false,
    corrupt: false
  };
}

function fallbackSessionIdFromFile(fileName) {
  return fileName.replace(/^session-/, '').replace(/\.jsonl$|\.json$/, '');
}

export async function getGeminiSessionFiles(root, {
  projectFilter = null,
  subagents = false,
  names = true,
  listNoting = (dir, opts) => fs.readdir(dir, opts).catch(() => []),
  statNoting = (file) => fs.stat(file).catch(() => null),
  noteUnreadable = null,
  makeShortId = (_source, id) => String(id || '').replace(/-/g, '').slice(0, 8)
} = {}) {
  const tmpDir = path.join(root, 'tmp');
  const buckets = await listNoting(tmpDir, { withFileTypes: true });
  if (buckets.length === 0) return [];

  const projectsMap = await readProjectsMap(root);
  const wanted = projectFilter ? projectFilter.toLowerCase() : null;
  const byId = new Map();
  const agents = new Map();

  for (const bucketEntry of buckets) {
    if (!bucketEntry.isDirectory()) continue;
    const bucket = bucketEntry.name;
    const chatsDir = path.join(tmpDir, bucket, 'chats');
    const entries = await listNoting(chatsDir, { withFileTypes: true });
    if (entries.length === 0) continue;

    const resolvedProject = await resolveGeminiProject(root, bucket, projectsMap);
    const bucketParents = new Map();

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const isJsonl = /^session-.+\.jsonl$/.test(entry.name);
      const isJson = !isJsonl && /^session-.+\.json$/.test(entry.name);
      if (!isJsonl && !isJson) continue;

      const filePath = path.join(chatsDir, entry.name);
      const stat = await statNoting(filePath);
      if (!stat) continue;

      const format = isJsonl ? 'jsonl' : 'json';
      const head = await readGeminiDescriptorHeader(filePath, format, stat.size, stat.mtimeMs, names, noteUnreadable);
      if (head.unreadable) continue;
      if (head.corrupt) {
        noteUnreadable?.(filePath, 'corrupt header');
        continue;
      }
      const sessionId = head.sessionId || fallbackSessionIdFromFile(entry.name);
      const parentResolved = resolvedProject || head.directories?.[0] || null;
      const project = parentResolved || bucket;

      const descriptor = {
        sessionId,
        shortId: makeShortId('gemini', sessionId),
        source: 'gemini',
        format,
        project,
        projectEncoded: bucket,
        filePath,
        size: stat.size,
        modifiedAt: stat.mtime,
        startedAt: head.startedAt || null
      };
      if (head.title) {
        descriptor.title = head.title;
        descriptor.named = true;
      }

      if (parentResolved) bucketParents.set(sessionId, parentResolved);
      const existing = byId.get(sessionId);
      if (!existing ||
        descriptor.modifiedAt > existing.modifiedAt ||
        (descriptor.modifiedAt.getTime() === existing.modifiedAt.getTime() && format === 'jsonl' && existing.format !== 'jsonl')) {
        byId.set(sessionId, descriptor);
      }
    }

    if (subagents) {
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const parentSessionId = entry.name;
        const subDir = path.join(chatsDir, parentSessionId);
        const subEntries = await listNoting(subDir, { withFileTypes: true });
        for (const sub of subEntries) {
          if (!sub.isFile()) continue;
          const isJsonl = sub.name.endsWith('.jsonl');
          const isJson = !isJsonl && sub.name.endsWith('.json');
          if (!isJsonl && !isJson) continue;

          const filePath = path.join(subDir, sub.name);
          const stat = await statNoting(filePath);
          if (!stat) continue;

          const format = isJsonl ? 'jsonl' : 'json';
          const head = await readGeminiDescriptorHeader(filePath, format, stat.size, stat.mtimeMs, false, noteUnreadable);
          if (head.unreadable) continue;
          if (head.corrupt) {
            noteUnreadable?.(filePath, 'corrupt header');
            continue;
          }
          const sessionId = head.sessionId || fallbackSessionIdFromFile(sub.name);
          const project = resolvedProject || bucketParents.get(parentSessionId) || head.directories?.[0] || bucket;

          const descriptor = {
            sessionId,
            shortId: makeShortId('gemini', sessionId),
            source: 'gemini',
            format,
            project,
            projectEncoded: bucket,
            filePath,
            size: stat.size,
            modifiedAt: stat.mtime,
            startedAt: head.startedAt || null,
            subagent: true,
            parentSessionId
          };
          if (head.title) descriptor.title = head.title;

          const existing = agents.get(sessionId);
          if (!existing || descriptor.modifiedAt > existing.modifiedAt) {
            agents.set(sessionId, descriptor);
          }
        }
      }
    }
  }

  const matchesFilter = (session) => wanted === null ||
    session.project.toLowerCase().includes(wanted) ||
    (session.projectEncoded || '').toLowerCase().includes(wanted);

  const mainSessions = [...byId.values()].filter(matchesFilter);
  const subagentSessions = [...agents.values()].filter(matchesFilter);
  return [...mainSessions, ...subagentSessions].sort((a, b) => b.modifiedAt - a.modifiedAt);
}

function extractGeminiTextBlocks(content) {
  if (typeof content === 'string') {
    return content.trim() ? [{ type: 'text', text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const part of content) {
    if (typeof part === 'string') {
      if (part.trim()) blocks.push({ type: 'text', text: part });
    } else if (part && typeof part === 'object' && typeof part.text === 'string' && part.text.trim()) {
      blocks.push({ type: 'text', text: part.text });
    }
  }
  return blocks;
}

function extractGeminiToolBlocks(msg) {
  const blocks = [];
  if (Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
    for (const tc of msg.toolCalls) {
      if (!tc || typeof tc !== 'object' || !tc.name) continue;
      blocks.push({
        type: 'tool_use',
        name: tc.name,
        input: tc.args !== undefined ? tc.args : {}
      });
    }
    return blocks;
  }
  if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      const call = part?.functionCall;
      if (!call || typeof call !== 'object' || !call.name) continue;
      blocks.push({
        type: 'tool_use',
        name: call.name,
        input: call.args !== undefined ? call.args : {}
      });
    }
  }
  return blocks;
}

function hasFunctionResponsePart(content) {
  return Array.isArray(content) && content.some(part => part && typeof part === 'object' && 'functionResponse' in part);
}

// Strip heavy payloads (tool outputs, thoughts, token counts, inline binary
// attachments) as each JSONL line is ingested so replaying multi-megabyte
// screenshot sessions uses minimal memory.
function compactGeminiContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts = [];
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push(part);
    } else if (part && typeof part === 'object') {
      if (typeof part.text === 'string') parts.push({ text: part.text });
      else if (part.functionCall && typeof part.functionCall === 'object') {
        parts.push({ functionCall: { name: part.functionCall.name, args: part.functionCall.args } });
      }
    }
  }
  return parts;
}

function compactGeminiToolCalls(toolCalls) {
  if (!Array.isArray(toolCalls)) return undefined;
  return toolCalls
    .filter(tc => tc && typeof tc === 'object' && tc.name)
    .map(tc => ({
      id: typeof tc.id === 'string' && tc.id ? tc.id : undefined,
      name: tc.name,
      args: tc.args !== undefined ? tc.args : {}
    }));
}

function mergePatchedToolCalls(existingToolCalls, patchToolCalls) {
  if (!Array.isArray(patchToolCalls)) return existingToolCalls;
  const merged = Array.isArray(existingToolCalls) ? existingToolCalls.map(tc => ({ ...tc })) : [];
  const byId = new Map();
  merged.forEach((tc, index) => {
    if (tc.id) byId.set(tc.id, index);
  });
  for (const patch of patchToolCalls) {
    if (!patch || typeof patch !== 'object') continue;
    const id = typeof patch.id === 'string' && patch.id ? patch.id : undefined;
    if (id && byId.has(id)) {
      const target = merged[byId.get(id)];
      if (typeof patch.name === 'string' && patch.name) target.name = patch.name;
      if (patch.args !== undefined) target.args = patch.args;
      continue;
    }
    if (typeof patch.name === 'string' && patch.name) {
      const added = { id, name: patch.name, args: patch.args !== undefined ? patch.args : {} };
      if (id) byId.set(id, merged.length);
      merged.push(added);
    }
  }
  return merged;
}

function compactGeminiRecord(record) {
  const compact = {
    id: typeof record.id === 'string' && record.id ? record.id : undefined,
    type: record.type,
    timestamp: record.timestamp,
    model: typeof record.model === 'string' && record.model ? record.model : undefined,
    isToolResponse: hasFunctionResponsePart(record.content)
  };
  if ('content' in record) compact.content = compactGeminiContent(record.content);
  if ('toolCalls' in record) compact.toolCalls = compactGeminiToolCalls(record.toolCalls);
  return compact;
}

function normalizeGeminiMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const messageId = typeof msg.id === 'string' && msg.id && !msg.id.startsWith('__anon_') && !msg.id.includes(':')
    ? msg.id
    : undefined;

  if (msg.type === 'user') {
    if (msg.isToolResponse || hasFunctionResponsePart(msg.content)) return null;
    const content = extractGeminiTextBlocks(msg.content)
      .filter(block => !isInternalGeminiUserText(block.text));
    if (content.length === 0) return null;
    const out = {
      type: 'user',
      source: 'gemini',
      timestamp: msg.timestamp || undefined,
      message: { role: 'user', content }
    };
    if (messageId) out.messageId = messageId;
    return out;
  }

  if (msg.type === 'gemini') {
    const textBlocks = extractGeminiTextBlocks(msg.content);
    const toolBlocks = extractGeminiToolBlocks(msg);
    const content = [...textBlocks, ...toolBlocks];
    if (content.length === 0) return null;
    const out = {
      type: 'assistant',
      source: 'gemini',
      timestamp: msg.timestamp || undefined,
      message: {
        role: 'assistant',
        model: typeof msg.model === 'string' && msg.model ? msg.model : undefined,
        content
      }
    };
    if (messageId) out.messageId = messageId;
    return out;
  }

  return null;
}

function applyGeminiPatch(messagesMap, patchObj) {
  const applyOne = (update) => {
    if (!update || typeof update !== 'object' || typeof update.id !== 'string') return;
    const existing = messagesMap.get(update.id);
    if (!existing) return;
    const merged = { ...existing };
    if (typeof update.type === 'string') merged.type = update.type;
    if (update.timestamp !== undefined) merged.timestamp = update.timestamp;
    if (typeof update.model === 'string' && update.model) merged.model = update.model;
    if ('content' in update) {
      merged.isToolResponse = hasFunctionResponsePart(update.content);
      merged.content = compactGeminiContent(update.content);
    }
    if ('toolCalls' in update) {
      merged.toolCalls = mergePatchedToolCalls(existing.toolCalls, update.toolCalls);
    }
    messagesMap.set(update.id, merged);
  };

  if (typeof patchObj.id === 'string') applyOne(patchObj);
  if (Array.isArray(patchObj.updates)) {
    for (const update of patchObj.updates) applyOne(update);
  }
  if (Array.isArray(patchObj.removeIds)) {
    for (const id of patchObj.removeIds) {
      if (typeof id === 'string') messagesMap.delete(id);
    }
  }
  if (Array.isArray(patchObj.orderIds)) {
    const ordered = new Set();
    const reordered = [];
    for (const id of patchObj.orderIds) {
      if (typeof id === 'string' && messagesMap.has(id) && !ordered.has(id)) {
        ordered.add(id);
        reordered.push([id, messagesMap.get(id)]);
      }
    }
    const prefix = [];
    for (const [id, msg] of messagesMap.entries()) {
      if (!ordered.has(id)) prefix.push([id, msg]);
    }
    messagesMap.clear();
    for (const [id, msg] of [...prefix, ...reordered]) messagesMap.set(id, msg);
  }
}

// Split JSONL strictly on \n (not Node's readline, which splits on U+2028/U+2029
// inside JSON strings and drops valid records), scanning each chunk once in O(n).
async function* newlineLines(input) {
  let parts = [];
  for await (const chunk of input) {
    let start = 0;
    let at;
    while ((at = chunk.indexOf('\n', start)) !== -1) {
      const piece = chunk.slice(start, at);
      const line = parts.length > 0 ? (parts.push(piece), parts.join('')) : piece;
      parts = [];
      start = at + 1;
      yield line.endsWith('\r') ? line.slice(0, -1) : line;
    }
    if (start < chunk.length) parts.push(chunk.slice(start));
  }
  if (parts.length > 0) {
    const line = parts.join('');
    yield line.endsWith('\r') ? line.slice(0, -1) : line;
  }
}

async function replayGeminiJsonlStream(filePath) {
  const messagesMap = new Map();
  let synthetic = 0;
  const input = createReadStream(filePath, { encoding: 'utf8' });
  try {
    for await (const line of newlineLines(input)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let record;
      try {
        record = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue;

      if (typeof record.$rewindTo === 'string') {
        if (messagesMap.has(record.$rewindTo)) {
          const keys = [...messagesMap.keys()];
          const at = keys.indexOf(record.$rewindTo);
          for (let i = at; i < keys.length; i++) messagesMap.delete(keys[i]);
        }
        continue;
      }

      if (record.$patch && typeof record.$patch === 'object') {
        applyGeminiPatch(messagesMap, record.$patch);
        continue;
      }

      if (record.$set && typeof record.$set === 'object') continue;

      if (typeof record.sessionId === 'string' && typeof record.projectHash === 'string' && !record.type) {
        continue;
      }

      if (typeof record.type === 'string') {
        const id = typeof record.id === 'string' && record.id ? record.id : `__anon_${synthetic++}`;
        messagesMap.set(id, compactGeminiRecord(record));
      }
    }
  } finally {
    input.destroy();
  }

  return [...messagesMap.values()];
}

export async function streamGeminiMessages(session, callback, { throwOnReadError = false, warnUnreadable = null } = {}) {
  let rawMessages = [];
  if (session.format === 'json' || session.filePath.endsWith('.json')) {
    let raw;
    try {
      raw = await fs.readFile(session.filePath, 'utf8');
    } catch (error) {
      if (throwOnReadError) throw error;
      warnUnreadable?.(session.filePath, error);
      return;
    }
    try {
      const doc = JSON.parse(raw);
      if (Array.isArray(doc?.messages)) rawMessages = doc.messages;
    } catch {
      return;
    }
  } else {
    try {
      rawMessages = await replayGeminiJsonlStream(session.filePath);
    } catch (error) {
      if (throwOnReadError) throw error;
      warnUnreadable?.(session.filePath, error);
      return;
    }
  }

  for (const rawMsg of rawMessages) {
    const normalized = normalizeGeminiMessage(rawMsg);
    if (!normalized) continue;
    if (callback(normalized) === true) return;
  }
}

export async function getGeminiHistoryEntries(root, {
  timestampDate,
  listNoting = (dir, opts) => fs.readdir(dir, opts).catch(() => [])
} = {}) {
  const tmpDir = path.join(root, 'tmp');
  const buckets = await listNoting(tmpDir, { withFileTypes: true });
  if (buckets.length === 0) return [];

  const projectsMap = await readProjectsMap(root);
  const entries = [];

  for (const bucketEntry of buckets) {
    if (!bucketEntry.isDirectory()) continue;
    const bucket = bucketEntry.name;
    const logsPath = path.join(tmpDir, bucket, 'logs.json');
    if (!existsSync(logsPath)) continue;

    let records;
    try {
      records = JSON.parse(await fs.readFile(logsPath, 'utf8'));
    } catch {
      continue;
    }
    if (!Array.isArray(records)) continue;

    const projectPath = (await resolveGeminiProject(root, bucket, projectsMap)) || bucket;
    for (const item of records) {
      if (!item || typeof item !== 'object' || item.type !== 'user') continue;
      if (typeof item.message !== 'string' || !item.message.trim()) continue;
      if (isInternalGeminiUserText(item.message)) continue;
      const date = timestampDate ? timestampDate(item.timestamp) : new Date(item.timestamp);
      const timestamp = date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
      entries.push({
        source: 'gemini',
        sessionId: typeof item.sessionId === 'string' && item.sessionId ? item.sessionId : null,
        timestamp,
        projectPath,
        display: item.message
      });
    }
  }

  return entries;
}
