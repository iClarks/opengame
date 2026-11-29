/** Tool loop for the browser remix assistant. File changes stay in the local draft. */

import { addFile, safeDraftPath, withFileText } from './drafts.mjs';
import { decodeText, isTextPath } from './preview.mjs';
import { providers } from './model-proxy.mjs';

export const maxReadChars = 350_000;
export const maxWriteChars = 350_000;
export const maxToolCalls = 12;
const modelProxyPath = '/api/model';

export const agentTools = [
  {
    name: 'list_files',
    description: '列出当前草稿里的全部文件路径。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_file',
    description: '读取草稿里的一个文本文件。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '草稿内的文件路径' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description: '新建或覆盖草稿里的一个文本文件。写入后预览会更新。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '草稿内的文件路径' },
        content: { type: 'string', description: '完整的新文件内容' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
];

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function argsObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  return JSON.parse(value);
}

export function applyAgentTool(draft, name, rawArgs, now = Date.now()) {
  let args;
  try {
    args = argsObject(rawArgs);
  } catch {
    return { draft, output: { error: 'invalid-arguments' }, changed: false };
  }
  try {
    if (name === 'list_files') {
      const files = [...draft.files]
        .map(file => ({ path: file.name, bytes: file.data.byteLength, text: isTextPath(file.name) }))
        .sort((left, right) => left.path.localeCompare(right.path));
      return { draft, output: { entry: draft.entry, files }, changed: false };
    }
    if (name === 'read_file') {
      const path = safeDraftPath(args.path);
      const file = draft.files.find(entry => entry.name === path);
      if (!file) return { draft, output: { error: 'missing-file', path }, changed: false };
      if (!isTextPath(path)) return { draft, output: { error: 'binary-file', path }, changed: false };
      const content = decodeText(file.data);
      if (content.length > maxReadChars) {
        return {
          draft,
          output: { path, content: content.slice(0, maxReadChars), truncated: true },
          changed: false,
        };
      }
      return { draft, output: { path, content }, changed: false };
    }
    if (name === 'write_file') {
      const path = safeDraftPath(args.path);
      if (!isTextPath(path)) return { draft, output: { error: 'binary-file', path }, changed: false };
      const content = typeof args.content === 'string' ? args.content : '';
      if (typeof args.content !== 'string') return { draft, output: { error: 'invalid-arguments', path }, changed: false };
      if (content.length > maxWriteChars) return { draft, output: { error: 'too-large', path }, changed: false };
      const exists = draft.files.some(file => file.name === path);
      const next = exists ? withFileText(draft, path, content, now) : addFile(draft, path, content, now);
      return { draft: next, output: { path, bytes: new TextEncoder().encode(content).byteLength, created: !exists }, changed: true };
    }
    return { draft, output: { error: 'unknown-tool' }, changed: false };
  } catch (error) {
    return { draft, output: { error: error.code || 'tool-failed' }, changed: false };
  }
}

export function systemPrompt(draft) {
  const names = draft.files.map(file => file.name.replace(/[\u0000-\u001f]/g, ''));
  return [
    '你是这个浏览器草稿里的游戏开发助手。用简体中文回复。',
    '你只能用工具列出、读取和写入当前草稿里的文件。不能访问网络，也不能看到预览画面。',
    '先读相关文件，再做完成请求所需的最小修改。写入之后页面会刷新预览。',
    '不要索要或复述 API 密钥。',
    '当前文件：',
    ...names.map(name => `- ${name}`),
  ].join('\n');
}

function schemaWithoutAdditional(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const next = { ...schema };
  delete next.additionalProperties;
  if (next.properties) {
    next.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) => [key, schemaWithoutAdditional(value)]));
  }
  return next;
}

function openaiTools() {
  return agentTools.map(tool => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

function recentConversation(messages, limit = 16) {
  const system = messages.filter(message => message.role === 'system');
  const rest = messages.filter(message => message.role !== 'system');
  if (rest.length <= limit) return [...system, ...rest];
  let start = rest.length - limit;
  while (start > 0 && rest[start].role === 'tool') start -= 1;
  return [...system, ...rest.slice(start)];
}

function argumentString(value) {
  if (typeof value === 'string') return value || '{}';
  return JSON.stringify(value || {});
}

function toOpenAI(messages) {
  return recentConversation(messages).map(message => {
    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant',
        content: message.content || null,
        tool_calls: message.toolCalls.map(call => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: argumentString(call.arguments) },
        })),
      };
    }
    if (message.role === 'tool') return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
    return { role: message.role, content: message.content };
  });
}

function toAnthropic(messages) {
  const system = messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
  const out = [];
  for (const message of recentConversation(messages).filter(item => item.role !== 'system')) {
    if (message.role === 'user') {
      out.push({ role: 'user', content: message.content });
    } else if (message.role === 'assistant') {
      const content = [];
      if (message.content) content.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls || []) {
        let input = {};
        try { input = argsObject(call.arguments); } catch { input = {}; }
        content.push({ type: 'tool_use', id: call.id, name: call.name, input });
      }
      if (content.length) out.push({ role: 'assistant', content });
    } else if (message.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: message.toolCallId, content: message.content };
      const last = out.at(-1);
      if (last?.role === 'user' && Array.isArray(last.content)) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    }
  }
  return { system, messages: out };
}

function toGemini(messages) {
  const system = messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
  const contents = [];
  for (const message of recentConversation(messages).filter(item => item.role !== 'system')) {
    if (message.role === 'user') contents.push({ role: 'user', parts: [{ text: message.content }] });
    if (message.role === 'assistant') {
      const parts = [];
      if (message.content) parts.push({ text: message.content });
      for (const call of message.toolCalls || []) {
        let args = {};
        try { args = argsObject(call.arguments); } catch { args = {}; }
        parts.push({ functionCall: { name: call.name, args } });
      }
      if (parts.length) contents.push({ role: 'model', parts });
    }
    if (message.role === 'tool') {
      let response = {};
      try { response = JSON.parse(message.content); } catch { response = { result: message.content }; }
      const part = { functionResponse: { name: message.name, response } };
      const last = contents.at(-1);
      if (last?.role === 'user' && last.parts.every(item => item.functionResponse)) last.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
    }
  }
  return {
    systemInstruction: system ? { parts: [{ text: system }] } : undefined,
    contents,
  };
}

export function providerPayload(provider, messages, stream = true) {
  const style = providers[provider]?.style;
  if (!style) throw fail('unknown-provider');
  if (style === 'anthropic') {
    const converted = toAnthropic(messages);
    return {
      max_tokens: 4096,
      temperature: 0.2,
      stream,
      system: converted.system,
      messages: converted.messages,
      tools: agentTools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })),
    };
  }
  if (style === 'gemini') {
    const converted = toGemini(messages);
    return {
      systemInstruction: converted.systemInstruction,
      contents: converted.contents,
      tools: [{ functionDeclarations: agentTools.map(tool => ({
        name: tool.name,
        description: tool.description,
        parameters: schemaWithoutAdditional(tool.parameters),
      })) }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 4096 },
    };
  }
  return {
    temperature: 0.2,
    stream,
    messages: toOpenAI(messages),
    tools: openaiTools(),
  };
}

export function buildProxyRequest(profile, messages, stream = true) {
  const payload = providerPayload(profile.provider, messages, stream);
  const envelope = {
    provider: profile.provider,
    model: profile.model,
    stream: stream !== false,
    payload,
  };
  if (profile.provider === 'custom') envelope.baseUrl = profile.baseUrl;
  return {
    path: modelProxyPath,
    headers: { 'content-type': 'application/json', 'x-api-key': profile.apiKey },
    body: JSON.stringify(envelope),
  };
}

export function scrubSecret(text, secret) {
  const raw = String(text || '');
  if (!secret || secret.length < 4) return raw.slice(0, 280);
  return raw.split(secret).join('••••').slice(0, 280);
}

const failureText = {
  'blocked-host': '这个地址不在允许的范围内。',
  'private-address': '这个地址指向内网或本机，不能用。',
  'invalid-base-url': '接口地址需要是公网 HTTPS，并且只能用来调用聊天接口。',
  'unknown-provider': '还不能用这个服务。',
  'invalid-model': '模型编号不正确。',
  'missing-key': '先填写密钥。',
  'invalid-name': '名称需要填写，并且不要超过 40 个字。',
  'invalid-request': '这次请求不正确。',
  'too-large': '这次请求太大了。',
  'cross-origin': '密钥只能发给这个网站。',
  'key-destination': '密钥只能发给这个网站。',
  'unresolved': '没能确认这个地址是公网，所以没有转发。',
  'upstream-redirect': '模型服务想跳转到别的地址，已拒绝。',
  'upstream': '模型服务没有连上。',
  'aborted': '',
};

export function explainModelError(error, apiKey) {
  const code = error?.code || '';
  if (code === 'aborted') return '';
  if (failureText[code]) return failureText[code];
  if (error?.status === 401 || error?.status === 403) return '密钥被拒绝了。请检查密钥和模型编号。';
  if (error?.status === 429) return '请求太频繁，等一下再试。';
  if (error?.status === 404) return '没有这个模型接口。';
  const detail = scrubSecret(error?.detail || '', apiKey);
  if (detail && !detail.includes('<')) {
    try {
      const parsed = JSON.parse(detail);
      const text = parsed?.error?.message || parsed?.message;
      if (typeof text === 'string' && text.trim() && text.length < 180 && !text.includes(apiKey || '')) {
        return `模型没有完成：${text.trim()}`;
      }
    } catch { /* Provider text is not shown raw. */ }
  }
  return '模型没有完成这次修改。';
}

export async function postModelRequest(spec, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (spec?.path !== modelProxyPath || String(spec.path).includes('://')) throw fail('key-destination');
  return fetchImpl(spec.path, {
    method: 'POST',
    headers: spec.headers,
    body: spec.body,
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
  });
}

function splitSse(buffer, flush) {
  const text = flush ? `${buffer}\n\n` : buffer;
  const parts = text.split('\n\n');
  const rest = flush ? '' : (parts.pop() ?? '');
  const events = [];
  for (const part of parts) {
    if (!part.trim()) continue;
    let event = 'message';
    const data = [];
    for (const line of part.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) events.push({ event, data: data.join('\n') });
  }
  return { events, rest };
}

function copyCall(call) {
  return { id: call.id, name: call.name, arguments: call.arguments };
}

function applyOpenAI(state, data) {
  if (!data || data === '[DONE]') return;
  const json = JSON.parse(data);
  const delta = json.choices?.[0]?.delta || {};
  if (typeof delta.content === 'string') state.text += delta.content;
  for (const call of delta.tool_calls || []) {
    const index = Number.isInteger(call.index) ? call.index : state.toolCalls.length;
    if (!state.toolCalls[index]) state.toolCalls[index] = { id: '', name: '', arguments: '' };
    const slot = state.toolCalls[index];
    if (call.id) slot.id = call.id;
    if (call.function?.name) slot.name += call.function.name;
    if (typeof call.function?.arguments === 'string') slot.arguments += call.function.arguments;
  }
}

function applyAnthropic(state, event) {
  const json = JSON.parse(event.data);
  if (json.type === 'content_block_start' && json.content_block?.type === 'text') {
    state.blocks[json.index] = { type: 'text', text: json.content_block.text || '' };
  }
  if (json.type === 'content_block_start' && json.content_block?.type === 'tool_use') {
    state.blocks[json.index] = {
      type: 'tool',
      id: json.content_block.id || '',
      name: json.content_block.name || '',
      arguments: '',
    };
  }
  if (json.type === 'content_block_delta' && json.delta?.type === 'text_delta') {
    const block = state.blocks[json.index];
    if (block?.type === 'text') block.text += json.delta.text || '';
  }
  if (json.type === 'content_block_delta' && json.delta?.type === 'input_json_delta') {
    const block = state.blocks[json.index];
    if (block?.type === 'tool') block.arguments += json.delta.partial_json || '';
  }
  state.text = state.blocks.filter(block => block?.type === 'text').map(block => block.text).join('');
  state.toolCalls = state.blocks.filter(block => block?.type === 'tool');
}

function applyGemini(state, data) {
  const json = JSON.parse(data);
  const parts = json.candidates?.[0]?.content?.parts || [];
  for (const part of parts) {
    if (typeof part.text === 'string') state.text += part.text;
    if (part.functionCall?.name) {
      state.toolCalls.push({
        id: `call_${state.toolCalls.length + 1}`,
        name: part.functionCall.name,
        arguments: JSON.stringify(part.functionCall.args || {}),
      });
    }
  }
}

function applySse(style, state, event) {
  try {
    if (style === 'anthropic') applyAnthropic(state, event);
    else if (style === 'gemini') applyGemini(state, event.data);
    else applyOpenAI(state, event.data);
  } catch {
    /* Ignore a malformed event and keep the parts already parsed. */
  }
}

function finishCalls(state) {
  return state.toolCalls.filter(call => call?.name).map((call, index) => ({
    id: call.id || `call_${index + 1}`,
    name: call.name,
    arguments: call.arguments || '{}',
  }));
}

export function createStreamParser(style) {
  let buffer = '';
  const state = { text: '', toolCalls: [], blocks: [] };
  return {
    push(chunk) {
      buffer += String(chunk || '').replace(/\r\n/g, '\n');
      const split = splitSse(buffer, false);
      buffer = split.rest;
      for (const event of split.events) applySse(style, state, event);
      return { text: state.text, toolCalls: finishCalls(state) };
    },
    finish() {
      const split = splitSse(buffer, true);
      buffer = '';
      for (const event of split.events) applySse(style, state, event);
      return { text: state.text, toolCalls: finishCalls(state) };
    },
  };
}

export function parseComplete(style, text) {
  const json = JSON.parse(text);
  if (style === 'anthropic') {
    const blocks = json.content || [];
    return {
      text: blocks.filter(block => block.type === 'text').map(block => block.text || '').join(''),
      toolCalls: blocks.filter(block => block.type === 'tool_use').map((block, index) => ({
        id: block.id || `call_${index + 1}`,
        name: block.name,
        arguments: JSON.stringify(block.input || {}),
      })),
    };
  }
  if (style === 'gemini') {
    const parts = json.candidates?.[0]?.content?.parts || [];
    const toolCalls = [];
    let content = '';
    for (const part of parts) {
      if (typeof part.text === 'string') content += part.text;
      if (part.functionCall?.name) {
        toolCalls.push({
          id: `call_${toolCalls.length + 1}`,
          name: part.functionCall.name,
          arguments: JSON.stringify(part.functionCall.args || {}),
        });
      }
    }
    return { text: content, toolCalls };
  }
  const message = json.choices?.[0]?.message || {};
  return {
    text: message.content || '',
    toolCalls: (message.tool_calls || []).filter(call => call.function?.name).map((call, index) => ({
      id: call.id || `call_${index + 1}`,
      name: call.function.name,
      arguments: call.function.arguments || '{}',
    })),
  };
}

async function readModelOutput(style, response, onText) {
  if (!response.ok) {
    const detail = await response.text();
    let code = 'model-failed';
    try {
      const parsed = JSON.parse(detail);
      if (typeof parsed.error === 'string') code = parsed.error;
    } catch { /* Provider bodies are not our error codes. */ }
    throw Object.assign(new Error(code), { code, status: response.status, detail });
  }
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('json') && !contentType.includes('event-stream')) return parseComplete(style, await response.text());
  const parser = createStreamParser(style);
  if (!response.body) return parser.finish();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    if (raw.length < 1_000_000) raw += chunk;
    const snapshot = parser.push(chunk);
    if (snapshot.text) onText?.(snapshot.text);
  }
  const done = parser.finish();
  if (!done.text && !done.toolCalls.length && raw.trim().startsWith('{')) {
    try {
      const parsed = parseComplete(style, raw);
      if (parsed.text) onText?.(parsed.text);
      return parsed;
    } catch { /* Keep the empty stream result. */ }
  }
  if (done.text) onText?.(done.text);
  return done;
}

export async function runAgentTurn({
  draft,
  history,
  profile,
  request,
  onText,
  onTool,
  onDraft,
  maxRounds = 6,
  signal,
}) {
  const send = request || ((spec, abortSignal) => postModelRequest(spec, { signal: abortSignal }));
  const style = providers[profile.provider]?.style;
  if (!style) throw fail('unknown-provider');
  let current = draft;
  const working = history.map(message => ({ ...message }));
  const writes = [];
  let truncated = false;
  for (let round = 0; round < maxRounds; round += 1) {
    if (signal?.aborted) throw fail('aborted');
    const messages = [{ role: 'system', content: systemPrompt(current) }, ...working];
    const spec = buildProxyRequest(profile, messages, true);
    const response = await send(spec, signal);
    let parsed;
    try {
      parsed = await readModelOutput(style, response, text => onText?.({ round, text }));
    } catch (error) {
      if (error?.detail) error.detail = scrubSecret(error.detail, profile.apiKey);
      throw error;
    }
    const toolCalls = parsed.toolCalls || [];
    working.push({ role: 'assistant', content: parsed.text || '', toolCalls });
    if (!toolCalls.length) return { draft: current, history: working, writes, truncated: false };
    let executed = 0;
    for (const call of toolCalls) {
      if (signal?.aborted) throw fail('aborted');
      const allowed = executed < maxToolCalls;
      const applied = allowed
        ? applyAgentTool(current, call.name, call.arguments)
        : { draft: current, output: { error: 'too-many-tools' }, changed: false };
      if (allowed) executed += 1;
      if (applied.changed) {
        current = applied.draft;
        writes.push(applied.output.path);
        onDraft?.(current, applied.output.path);
      }
      onTool?.({ name: call.name, output: applied.output });
      working.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify(applied.output),
      });
    }
    truncated = round === maxRounds - 1;
  }
  return { draft: current, history: working, writes, truncated };
}
