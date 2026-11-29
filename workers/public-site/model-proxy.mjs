/**
 * Forwards one browser chat request to an allowlisted model host.
 * The API key is read from the request and attached upstream. It is not stored,
 * not returned, and not written to logs. A custom base URL can only become one
 * HTTPS OpenAI-compatible chat-completions request on a public host.
 */

export const maxProxyBytes = 2 * 1024 * 1024;
export const anthropicVersion = '2023-06-01';

export const providers = {
  openai: { id: 'openai', label: 'OpenAI', style: 'openai', defaultModel: 'gpt-4o-mini', host: 'api.openai.com' },
  anthropic: { id: 'anthropic', label: 'Anthropic', style: 'anthropic', defaultModel: 'claude-sonnet-4-5', host: 'api.anthropic.com' },
  gemini: { id: 'gemini', label: 'Gemini', style: 'gemini', defaultModel: 'gemini-2.5-flash', host: 'generativelanguage.googleapis.com' },
  openrouter: { id: 'openrouter', label: 'OpenRouter', style: 'openai', defaultModel: 'openai/gpt-4o-mini', host: 'openrouter.ai' },
  deepseek: { id: 'deepseek', label: 'DeepSeek', style: 'openai', defaultModel: 'deepseek-chat', host: 'api.deepseek.com' },
  custom: { id: 'custom', label: '自定义接口', style: 'openai', defaultModel: '', host: '' },
};

const secretFields = new Set(['apikey', 'api_key', 'authorization', 'x-api-key', 'x-goog-api-key']);
const blockedNames = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.google.com',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
  'kubernetes',
  'kubernetes.default',
  'kubernetes.default.svc',
]);

const errorStatus = {
  'invalid-request': 400,
  'invalid-base-url': 400,
  'unknown-provider': 400,
  'invalid-model': 400,
  'missing-key': 400,
  'blocked-host': 403,
  'private-address': 403,
  'cross-origin': 403,
  'unresolved': 502,
  'too-large': 413,
  'upstream': 502,
  'upstream-redirect': 502,
};

function fail(code) {
  return Object.assign(new Error(code), { code });
}

export function validModelId(model) {
  if (typeof model !== 'string' || model.length < 1 || model.length > 128) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:@+-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:@+-]*)*$/.test(model)) return false;
  return !model.includes('..') && !model.includes('//');
}

function parseHexGroup(group) {
  if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
  return Number.parseInt(group, 16);
}

function parseV4(value) {
  if (typeof value !== 'string' || !value) return null;
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const bytes = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const number = Number(part);
    if (number > 255) return null;
    bytes.push(number);
  }
  return bytes;
}

function parseV6(value) {
  let text = value;
  if (text.includes('.')) {
    const last = text.lastIndexOf(':');
    const v4 = parseV4(text.slice(last + 1));
    if (!v4) return null;
    const high = ((v4[0] << 8) | v4[1]).toString(16);
    const low = ((v4[2] << 8) | v4[3]).toString(16);
    text = `${text.slice(0, last)}:${high}:${low}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (head.some(group => parseHexGroup(group) == null) || tail.some(group => parseHexGroup(group) == null)) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(missing).fill('0'), ...tail];
  if (groups.length !== 8) return null;
  const bytes = [];
  for (const group of groups) {
    const number = parseHexGroup(group);
    bytes.push((number >> 8) & 255, number & 255);
  }
  return bytes;
}

export function parseIp(input) {
  if (typeof input !== 'string') return null;
  let value = input.trim().toLowerCase();
  if (!value || value.includes('%') || value.includes('/')) return null;
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  if (value.includes(':')) {
    const bytes = parseV6(value);
    return bytes ? { version: 6, bytes } : null;
  }
  const bytes = parseV4(value);
  return bytes ? { version: 4, bytes } : null;
}

function isBlockedV4(bytes) {
  const [a, b, c] = bytes;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return a >= 224;
}

function isBlockedV6(bytes) {
  const mapped = bytes.slice(0, 10).every(byte => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  if (mapped) return isBlockedV4(bytes.slice(12));
  if (bytes.slice(0, 12).every(byte => byte === 0)) return true;
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  const first = (bytes[0] << 8) | bytes[1];
  if ((first & 0xffc0) === 0xfe80) return true;
  if (bytes[0] === 0xff) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
  if (bytes[0] === 0x01 && bytes[1] === 0x00 && bytes.slice(2, 8).every(byte => byte === 0)) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return isBlockedV4(bytes.slice(2, 6));
  const nat64 = bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b;
  if (nat64 && bytes.slice(4, 12).every(byte => byte === 0)) return isBlockedV4(bytes.slice(12));
  return false;
}

/** True for private, loopback, link-local, metadata, and unparseable answers. Public addresses return false. */
export function isBlockedAddress(value) {
  const parsed = parseIp(value);
  if (!parsed) return true;
  return parsed.version === 4 ? isBlockedV4(parsed.bytes) : isBlockedV6(parsed.bytes);
}

export function isBlockedHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!host || host.length > 253) return true;
  if (parseIp(host)) return true;
  if (blockedNames.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localdomain') || host.endsWith('.arpa')) return true;
  if (!host.includes('.')) return true;
  return !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(host);
}

export function customChatUrl(input) {
  if (typeof input !== 'string' || !input || input.length > 300 || /[\s\0\\#]/.test(input) || input.includes('..')) {
    throw fail('invalid-base-url');
  }
  let url;
  try { url = new URL(input); } catch { throw fail('invalid-base-url'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || url.search) {
    throw fail('invalid-base-url');
  }
  if (/%/.test(url.pathname)) throw fail('invalid-base-url');
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (isBlockedHostname(hostname)) throw fail('blocked-host');
  let path = url.pathname.replace(/\/+$/, '');
  if (path && path.split('/').slice(1).some(part => !part || part === '.' || part === '..')) throw fail('invalid-base-url');
  if (!path.endsWith('/chat/completions')) path = `${path}/chat/completions`;
  if (!/^\/(?:[A-Za-z0-9._~+-]+\/)*chat\/completions$/.test(path)) throw fail('invalid-base-url');
  return `https://${hostname}${path}`;
}

export function normalizeBaseUrl(input) {
  return customChatUrl(input).replace(/\/chat\/completions$/, '');
}

export function officialChatUrl(provider, model, stream = true) {
  if (provider === 'openai') return `https://${providers.openai.host}/v1/chat/completions`;
  if (provider === 'anthropic') return `https://${providers.anthropic.host}/v1/messages`;
  if (provider === 'openrouter') return `https://${providers.openrouter.host}/api/v1/chat/completions`;
  if (provider === 'deepseek') return `https://${providers.deepseek.host}/chat/completions`;
  if (provider === 'gemini') {
    const action = stream ? 'streamGenerateContent' : 'generateContent';
    const query = stream ? '?alt=sse' : '';
    return `https://${providers.gemini.host}/v1beta/models/${encodeURIComponent(model)}:${action}${query}`;
  }
  throw fail('unknown-provider');
}

export async function resolveHostname(hostname, fetchImpl = globalThis.fetch) {
  const records = [];
  for (const type of ['A', 'AAAA']) {
    const endpoint = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`;
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'GET',
        headers: { accept: 'application/dns-json' },
        redirect: 'manual',
        cache: 'no-store',
      });
    } catch {
      throw fail('unresolved');
    }
    if (!response || response.status !== 200) {
      await response?.body?.cancel();
      throw fail('unresolved');
    }
    let body;
    try { body = await response.json(); } catch { throw fail('unresolved'); }
    for (const answer of body?.Answer || []) {
      if ((answer?.type === 1 || answer?.type === 28) && typeof answer.data === 'string') records.push(answer.data);
    }
  }
  return records;
}

async function assertPublicDns(hostname, resolve) {
  const records = await resolve(hostname);
  if (!Array.isArray(records) || records.length === 0 || records.some(record => isBlockedAddress(record))) {
    throw fail('private-address');
  }
}

export async function resolveUpstream({ provider, model, baseUrl, stream = true, resolve }) {
  if (!providers[provider]) throw fail('unknown-provider');
  if (!validModelId(model)) throw fail('invalid-model');
  if (provider === 'custom') {
    const href = customChatUrl(baseUrl);
    const hostname = new URL(href).hostname;
    await assertPublicDns(hostname, resolve || resolveHostname);
    return { href, provider, style: 'openai' };
  }
  return { href: officialChatUrl(provider, model, stream), provider, style: providers[provider].style };
}

function proxyError(code) {
  return new Response(JSON.stringify({ error: code }), {
    status: errorStatus[code] || 400,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function logProxy(log, event) {
  const safe = {};
  if (typeof event.message === 'string') safe.message = event.message.slice(0, 80);
  if (typeof event.provider === 'string' && providers[event.provider]) safe.provider = event.provider;
  if (Number.isInteger(event.status)) safe.status = event.status;
  log(JSON.stringify(safe));
}

async function readLimited(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxProxyBytes) throw fail('too-large');
  if (!request.body) throw fail('invalid-request');
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxProxyBytes) {
      await reader.cancel();
      throw fail('too-large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function validKey(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 512 && !/[\r\n\0]/.test(value);
}

function outboundPayload(payload, provider, model, stream) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw fail('invalid-request');
  const outbound = { ...payload };
  for (const field of Object.keys(outbound)) {
    if (secretFields.has(field.toLowerCase())) delete outbound[field];
  }
  if (provider === 'gemini') {
    delete outbound.model;
    delete outbound.stream;
  } else {
    outbound.model = model;
    outbound.stream = stream;
  }
  if (provider === 'anthropic' && !Number.isInteger(outbound.max_tokens)) outbound.max_tokens = 4096;
  return outbound;
}

function upstreamHeaders(provider, apiKey, origin) {
  const headers = new Headers();
  headers.set('content-type', 'application/json');
  headers.set('accept', 'text/event-stream, application/json');
  if (provider === 'anthropic') {
    headers.set('x-api-key', apiKey);
    headers.set('anthropic-version', anthropicVersion);
  } else if (provider === 'gemini') {
    headers.set('x-goog-api-key', apiKey);
  } else {
    headers.set('authorization', `Bearer ${apiKey}`);
  }
  if (provider === 'openrouter') {
    headers.set('http-referer', origin);
    headers.set('x-title', 'OpenGame');
  }
  return headers;
}

function sameOrigin(request) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  if (origin) {
    let parsed;
    try { parsed = new URL(origin); } catch { return false; }
    if (parsed.origin !== url.origin) return false;
  }
  const site = request.headers.get('sec-fetch-site');
  return !site || site === 'same-origin' || site === 'none';
}

export async function handleModelProxy(request, options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch;
  const resolve = options.resolve || (hostname => resolveHostname(hostname, fetchImpl));
  const log = options.log || (line => console.error(line));
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method' }), {
      status: 405,
      headers: { 'content-type': 'application/json; charset=utf-8', allow: 'POST', 'cache-control': 'no-store' },
    });
  }
  if (!sameOrigin(request)) return proxyError('cross-origin');
  const apiKey = request.headers.get('x-api-key');
  if (!validKey(apiKey)) return proxyError('missing-key');
  let provider = '';
  try {
    const raw = await readLimited(request);
    let body;
    try { body = JSON.parse(raw); } catch { throw fail('invalid-request'); }
    provider = body?.provider;
    const stream = body?.stream !== false;
    const target = await resolveUpstream({
      provider,
      model: body?.model,
      baseUrl: body?.baseUrl,
      stream,
      resolve,
    });
    const payload = outboundPayload(body?.payload, provider, body.model, stream);
    const init = {
      method: 'POST',
      headers: upstreamHeaders(provider, apiKey, new URL(request.url).origin),
      body: JSON.stringify(payload),
      redirect: 'manual',
      cache: 'no-store',
    };
    let upstream;
    try {
      upstream = await fetchImpl(target.href, init);
    } catch {
      logProxy(log, { message: 'model proxy failed', provider });
      return proxyError('upstream');
    }
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      logProxy(log, { message: 'model proxy refused redirect', provider, status: upstream.status });
      return proxyError('upstream-redirect');
    }
    const headers = new Headers();
    headers.set('content-type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
    headers.set('cache-control', 'no-store');
    headers.set('x-content-type-options', 'nosniff');
    if (!upstream.ok) logProxy(log, { message: 'model proxy upstream error', provider, status: upstream.status });
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    const code = errorStatus[error?.code] ? error.code : '';
    if (!code) logProxy(log, { message: 'model proxy failed', provider });
    return proxyError(code || 'invalid-request');
  }
}
