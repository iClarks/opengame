import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import worker from './index.ts';
import {
  customChatUrl, handleModelProxy, isBlockedAddress, maxProxyBytes, normalizeBaseUrl, officialChatUrl,
} from './model-proxy.mjs';

const secret = 'sk-test-SUPER-SECRET-KEY-9911';
const otherSecret = 'Bearer OTHER-SECRET-SHOULD-NOT-FORWARD';

function codeOf(run) {
  try {
    run();
    return '';
  } catch (error) {
    return error.code || '';
  }
}

function modelRequest(body, headers = {}) {
  return new Request('https://game.loohcs.com/api/model', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://game.loohcs.com',
      'x-api-key': secret,
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('custom chat URLs stay on public HTTPS chat-completions paths', () => {
  assert.equal(customChatUrl('https://api.siliconflow.cn/v1'), 'https://api.siliconflow.cn/v1/chat/completions');
  assert.equal(customChatUrl('https://api.siliconflow.cn/v1/'), 'https://api.siliconflow.cn/v1/chat/completions');
  assert.equal(customChatUrl('https://API.SiliconFlow.cn/v1/chat/completions'), 'https://api.siliconflow.cn/v1/chat/completions');
  assert.equal(customChatUrl('https://api.siliconflow.cn.:443/v1'), 'https://api.siliconflow.cn/v1/chat/completions');
  assert.equal(normalizeBaseUrl('https://api.siliconflow.cn/v1/chat/completions'), 'https://api.siliconflow.cn/v1');
  assert.equal(officialChatUrl('openai', 'gpt-4o-mini'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(officialChatUrl('anthropic', 'claude-sonnet-4-5'), 'https://api.anthropic.com/v1/messages');
  assert.equal(officialChatUrl('deepseek', 'deepseek-chat'), 'https://api.deepseek.com/chat/completions');
  assert.equal(officialChatUrl('openrouter', 'openai/gpt-4o-mini'), 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(
    officialChatUrl('gemini', 'gemini-2.5-flash', true),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
  );

  const blocked = [
    'http://api.siliconflow.cn/v1',
    'https://user:pass@api.siliconflow.cn/v1',
    'https://api.siliconflow.cn:8443/v1',
    'https://api.siliconflow.cn/v1?key=secret',
    'https://api.siliconflow.cn/v1/../../secret',
    'file:///etc/passwd',
    'data:text/plain,hi',
    'javascript:alert(1)',
    'https://api.siliconflow.cn/v1#fragment',
  ];
  for (const input of blocked) assert.equal(codeOf(() => customChatUrl(input)), 'invalid-base-url', input);

  const hosts = [
    'https://127.0.0.1/v1',
    'https://0x7f000001/v1',
    'https://2130706433/v1',
    'https://0177.0.0.1/v1',
    'https://127.1/v1',
    'https://[::1]/v1',
    'https://[::ffff:169.254.169.254]/v1',
    'https://[fd00::1]/',
    'https://169.254.169.254/latest',
    'https://10.0.0.1/',
    'https://192.168.1.20/',
    'https://172.16.0.5/',
    'https://1.1.1.1/v1',
    'https://localhost/v1',
    'https://foo.localhost/v1',
    'https://foo.local/v1',
    'https://foo.internal/v1',
    'https://metadata.google.internal/',
    'https://instance-data.ec2.internal/latest',
  ];
  for (const input of hosts) assert.equal(codeOf(() => customChatUrl(input)), 'blocked-host', input);
});

test('address checks reject private, loopback, link-local, and metadata targets', () => {
  for (const address of [
    '0.0.0.0', '10.1.2.3', '127.0.0.1', '100.64.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.168.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', 'fd00::1', 'fe80::1', '2001:db8::1',
    '2002:0a00:0001::', '64:ff9b::10.0.0.1', 'not-an-ip',
  ]) {
    assert.equal(isBlockedAddress(address), true, address);
  }
  for (const address of ['1.1.1.1', '8.8.8.8', '172.15.0.1', '172.32.0.1', '11.0.0.1', '2606:4700:4700::1111', '2002:0808:0808::', '64:ff9b::1.1.1.1']) {
    assert.equal(isBlockedAddress(address), false, address);
  }
});

test('the proxy rejects SSRF targets, ignores official base URLs, and does not keep keys', async () => {
  const logs = [];
  const errors = [];
  const original = console.error;
  console.error = (...args) => { errors.push(args.map(String).join(' ')); };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const href = String(url);
    if (href.includes('type=AAAA')) return Response.json({ Answer: [{ type: 28, data: '2606:4700:4700::1111' }] });
    if (href.includes('dns-query')) return Response.json({ Answer: [{ type: 1, data: '1.2.3.4' }] });
    if (href.endsWith('/redirected')) return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } });
    return new Response('data: {"ok":true}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream', 'set-cookie': `k=${secret}` } });
  };
  try {
    const blocked = await handleModelProxy(modelRequest({
      provider: 'custom', model: 'deepseek-ai/DeepSeek-V3', baseUrl: 'https://169.254.169.254/latest', stream: true, payload: { messages: [] },
    }), { fetch: fetchImpl, log: line => logs.push(line) });
    assert.equal(blocked.status, 403);
    assert.deepEqual(await blocked.json(), { error: 'blocked-host' });
    assert.equal(calls.length, 0);

    const privateDns = await handleModelProxy(modelRequest({
      provider: 'custom', model: 'deepseek-ai/DeepSeek-V3', baseUrl: 'https://169.254.169.254.nip.io/v1', payload: { messages: [] },
    }), {
      fetch: async (url) => {
        calls.push({ url: String(url) });
        return Response.json({ Answer: [{ type: 1, data: '169.254.169.254' }] });
      },
      log: line => logs.push(line),
    });
    assert.equal(privateDns.status, 403);
    assert.equal((await privateDns.json()).error, 'private-address');
    assert.equal(calls.some(call => String(call.url).includes('nip.io') && !String(call.url).includes('dns-query')), false);

    calls.length = 0;
    const official = await handleModelProxy(modelRequest({
      provider: 'openai',
      model: 'gpt-4o-mini',
      baseUrl: 'https://169.254.169.254/latest',
      payload: { model: 'evil-model', apiKey: secret, messages: [{ role: 'user', content: 'hi' }] },
    }, {
      authorization: otherSecret,
      cookie: 'session=abc',
    }), { fetch: fetchImpl, log: line => logs.push(line) });
    assert.equal(official.status, 200);
    assert.equal(official.headers.get('set-cookie'), null);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(calls[0].init.redirect, 'manual');
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get('authorization'), `Bearer ${secret}`);
    assert.equal(headers.get('cookie'), null);
    assert.equal(headers.get('x-api-key'), null);
    const forwarded = JSON.parse(calls[0].init.body);
    assert.equal(forwarded.model, 'gpt-4o-mini');
    assert.equal(forwarded.apiKey, undefined);
    assert.equal(calls[0].init.body.includes(secret), false);
    assert.equal(calls[0].init.body.includes('OTHER-SECRET'), false);

    const anthropic = await handleModelProxy(modelRequest({
      provider: 'anthropic', model: 'claude-sonnet-4-5', payload: { messages: [] },
    }), { fetch: fetchImpl, log: line => logs.push(line) });
    assert.equal(anthropic.status, 200);
    const anthropicHeaders = new Headers(calls.at(-1).init.headers);
    assert.equal(calls.at(-1).url, 'https://api.anthropic.com/v1/messages');
    assert.equal(anthropicHeaders.get('x-api-key'), secret);
    assert.equal(anthropicHeaders.get('authorization'), null);
    assert.equal(anthropicHeaders.get('anthropic-version'), '2023-06-01');

    const gemini = await handleModelProxy(modelRequest({
      provider: 'gemini', model: 'gemini-2.5-flash', payload: { model: 'other' },
    }), { fetch: fetchImpl, log: line => logs.push(line) });
    assert.equal(gemini.status, 200);
    assert.match(calls.at(-1).url, /models\/gemini-2\.5-flash:streamGenerateContent\?alt=sse$/);
    assert.equal(new Headers(calls.at(-1).init.headers).get('x-goog-api-key'), secret);
    assert.equal(JSON.parse(calls.at(-1).init.body).model, undefined);

    const custom = await handleModelProxy(modelRequest({
      provider: 'custom', model: 'Qwen/Qwen2.5-7B-Instruct', baseUrl: 'https://api.siliconflow.cn/v1', payload: { messages: [] },
    }), { fetch: fetchImpl, log: line => logs.push(line) });
    assert.equal(custom.status, 200);
    assert.equal(calls.at(-1).url, 'https://api.siliconflow.cn/v1/chat/completions');
    assert.equal(calls.filter(call => String(call.url).includes('dns-query')).length >= 2, true);

    calls.length = 0;
    const redirected = await handleModelProxy(modelRequest({
      provider: 'openai', model: 'gpt-4o-mini', payload: { messages: [] },
    }), {
      fetch: async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }),
      log: line => logs.push(line),
    });
    assert.equal(redirected.status, 502);
    const redirectBody = await redirected.text();
    assert.equal(redirectBody.includes('169.254'), false);
    assert.match(redirectBody, /upstream-redirect/);

    const failed = await handleModelProxy(modelRequest({
      provider: 'openai', model: 'gpt-4o-mini', payload: { messages: [{ role: 'user', content: secret }] },
    }), {
      fetch: async () => { throw new Error(`upstream blew up with ${secret}`); },
      log: line => logs.push(line),
    });
    assert.equal(failed.status, 502);
    assert.equal((await failed.text()).includes(secret), false);

    const first = await handleModelProxy(modelRequest({
      provider: 'deepseek', model: 'deepseek-chat', payload: {},
    }, { 'x-api-key': 'sk-first-key-AAAA' }), { fetch: fetchImpl, log: line => logs.push(line) });
    await first.body?.cancel();
    const second = await handleModelProxy(modelRequest({
      provider: 'deepseek', model: 'deepseek-chat', payload: {},
    }, { 'x-api-key': 'sk-second-key-BBBB' }), { fetch: fetchImpl, log: line => logs.push(line) });
    await second.body?.cancel();
    const authorizations = calls.filter(call => call.init).map(call => new Headers(call.init.headers).get('authorization'));
    assert.equal(authorizations.at(-2), 'Bearer sk-first-key-AAAA');
    assert.equal(authorizations.at(-1), 'Bearer sk-second-key-BBBB');

    const cross = await handleModelProxy(modelRequest({
      provider: 'openai', model: 'gpt-4o-mini', payload: {},
    }, { origin: 'https://evil.example' }), { fetch: fetchImpl, log: line => logs.push(line) });
    assert.equal(cross.status, 403);
    const method = await handleModelProxy(new Request('https://game.loohcs.com/api/model'), { fetch: fetchImpl });
    assert.equal(method.status, 405);
    const huge = await handleModelProxy(modelRequest({ provider: 'openai' }, { 'content-length': String(maxProxyBytes + 1) }), { fetch: fetchImpl });
    assert.equal(huge.status, 413);
    const badModel = await handleModelProxy(modelRequest({ provider: 'gemini', model: '../gemini-2.5-flash', payload: {} }), { fetch: fetchImpl });
    assert.equal(badModel.status, 400);
    assert.equal(calls.some(call => String(call.url).includes('../')), false);

    const joined = `${logs.join('\n')}\n${errors.join('\n')}`;
    assert.equal(joined.includes(secret), false);
    assert.equal(joined.includes('SUPER-SECRET'), false);
    assert.equal(joined.includes('OTHER-SECRET'), false);
    assert.equal(joined.includes('sk-first-key'), false);
    assert.equal(joined.includes('sk-second-key'), false);
  } finally {
    console.error = original;
  }

  const config = await readFile(path.join(import.meta.dirname, 'wrangler.jsonc'), 'utf8');
  const proxy = await readFile(path.join(import.meta.dirname, 'model-proxy.mjs'), 'utf8');
  assert.match(config, /"binding": "SHARES"/);
  assert.match(config, /"binding": "SHARE_BUCKET"/);
  assert.doesNotMatch(config, /d1_databases|"secrets"|api_token|sk-/i);
  assert.doesNotMatch(proxy, /SHARES|SHARE_BUCKET|kv_namespaces|r2_buckets/);
});

test('the worker routes model requests without storing them and still serves remix', async () => {
  const env = { ASSETS: { async fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname === '/remix.html') return new Response('<!doctype html><title>开发</title>');
    return new Response('missing', { status: 404 });
  } } };
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    assert.equal(init.redirect, 'manual');
    return new Response('ok', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const remix = await worker.fetch(new Request('https://game.loohcs.com/remix/tidebreaker'), env);
    assert.equal(remix.status, 200);
    assert.match(await remix.text(), /开发/);
    const response = await worker.fetch(modelRequest({ provider: 'openai', model: 'gpt-4o-mini', payload: { messages: [] } }), env);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'ok');
    assert.deepEqual(calls, ['https://api.openai.com/v1/chat/completions']);
    assert.deepEqual(Object.keys(env), ['ASSETS']);
  } finally {
    globalThis.fetch = original;
  }
});
