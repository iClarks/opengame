import test from 'node:test';
import assert from 'node:assert/strict';
import { createDraft } from './drafts.mjs';
import { buildPreviewDocument } from './preview.mjs';
import { memoryModelRepository, normalizeProfile, profileSummary } from './models.mjs';
import {
  applyAgentTool, buildProxyRequest, createStreamParser, explainModelError, parseComplete, postModelRequest, providerPayload, runAgentTurn,
} from './agent.mjs';

const secret = 'sk-test-SUPER-SECRET-KEY-9911';
const encode = text => new TextEncoder().encode(text);
const decode = bytes => new TextDecoder().decode(bytes);

function draft() {
  return createDraft({
    id: 'draft-a',
    templateId: 'tidebreaker',
    title: '草稿',
    entry: 'index.html',
    files: [
      { name: 'index.html', data: encode('<!doctype html><h1>Tide</h1>') },
      { name: 'cover.webp', data: Uint8Array.from([1, 2, 3]) },
    ],
    now: 10,
  });
}

function profile(overrides = {}) {
  return normalizeProfile({
    name: '工作用',
    provider: 'openai',
    model: 'gpt-4o-mini',
    apiKey: secret,
    ...overrides,
  }, 20);
}

test('profiles keep keys in storage and only a mask in the summary', async () => {
  const openai = profile();
  const custom = profile({
    name: '硅基流动',
    provider: 'custom',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    baseUrl: 'https://api.siliconflow.cn/v1/',
    apiKey: 'sf-test-OTHER-SECRET-KEY-2211',
  });
  assert.equal(openai.baseUrl, '');
  assert.equal(custom.baseUrl, 'https://api.siliconflow.cn/v1');
  assert.equal(JSON.stringify(profileSummary(openai)).includes('SUPER-SECRET'), false);
  assert.match(profileSummary(openai).keyMask, /9911$/);
  assert.equal(profile({ provider: 'openai', baseUrl: 'http://127.0.0.1/v1' }).baseUrl, '');
  assert.throws(() => profile({ provider: 'custom', baseUrl: 'https://127.0.0.1/v1', model: 'demo' }), /blocked-host/);
  assert.throws(() => profile({ apiKey: 'short' }), /missing-key/);

  const repo = memoryModelRepository();
  await repo.put(openai);
  await repo.put(custom);
  await repo.setActive(custom.id);
  const loaded = await repo.get(openai.id);
  loaded.apiKey = 'changed-key-value';
  assert.equal((await repo.get(openai.id)).apiKey, secret);
  assert.equal(await repo.getActive(), custom.id);
  await repo.remove(custom.id);
  assert.equal(await repo.getActive(), '');
  assert.equal((await repo.list()).length, 1);
});

test('agent file tools read and write the draft without changing the previous copy', () => {
  const source = draft();
  const listed = applyAgentTool(source, 'list_files', {});
  assert.deepEqual(listed.output.files.map(file => file.path), ['cover.webp', 'index.html']);
  assert.equal(listed.output.files.find(file => file.path === 'cover.webp').text, false);
  assert.equal(listed.changed, false);

  const read = applyAgentTool(source, 'read_file', { path: 'index.html' });
  assert.equal(read.output.content, '<!doctype html><h1>Tide</h1>');
  assert.equal(applyAgentTool(source, 'read_file', { path: 'cover.webp' }).output.error, 'binary-file');
  assert.equal(applyAgentTool(source, 'read_file', '{"path":"../secret.txt"}').output.error, 'unsafe-path');
  assert.equal(applyAgentTool(source, 'nope', {}).output.error, 'unknown-tool');

  const written = applyAgentTool(source, 'write_file', { path: 'index.html', content: '<!doctype html><h1>改好了</h1>' }, 30);
  assert.equal(written.changed, true);
  assert.equal(decode(source.files[0].data), '<!doctype html><h1>Tide</h1>');
  assert.match(buildPreviewDocument(written.draft.files, written.draft.entry), /改好了/);
  const created = applyAgentTool(written.draft, 'write_file', { path: 'notes/readme.txt', content: 'hello' }, 40);
  assert.equal(created.output.created, true);
  assert.equal(applyAgentTool(created.draft, 'read_file', { path: 'notes/readme.txt' }).output.content, 'hello');
  assert.equal(applyAgentTool(source, 'write_file', { path: 'cover.webp', content: 'no' }).output.error, 'binary-file');
});

test('provider requests go only to this site and keep the key out of the body', async () => {
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: '把标题改成蓝色' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', arguments: '{"path":"index.html"}' }] },
    { role: 'tool', toolCallId: 'c1', name: 'read_file', content: '{"content":"<h1>Tide</h1>"}' },
  ];
  for (const item of [
    profile(),
    profile({ provider: 'anthropic', model: 'claude-sonnet-4-5' }),
    profile({ provider: 'gemini', model: 'gemini-2.5-flash' }),
    profile({ provider: 'custom', model: 'deepseek-ai/DeepSeek-V3', baseUrl: 'https://api.siliconflow.cn/v1' }),
  ]) {
    const spec = buildProxyRequest(item, messages, true);
    assert.equal(spec.path, '/api/model');
    assert.deepEqual(Object.keys(spec.headers).sort(), ['content-type', 'x-api-key']);
    assert.equal(spec.headers['x-api-key'], item.apiKey);
    assert.equal(spec.body.includes(item.apiKey), false);
    assert.doesNotMatch(spec.body, /api\.openai\.com|api\.anthropic\.com|generativelanguage|openrouter\.ai|api\.deepseek\.com/);
    const envelope = JSON.parse(spec.body);
    assert.equal(envelope.provider, item.provider);
    assert.equal(envelope.payload.apiKey, undefined);
  }
  const openai = providerPayload('openai', messages, true);
  assert.equal(openai.messages.at(-1).role, 'tool');
  assert.equal(openai.messages.find(message => message.tool_calls).tool_calls[0].function.name, 'read_file');
  const anthropic = providerPayload('anthropic', messages, true);
  assert.equal(anthropic.max_tokens, 4096);
  assert.equal(anthropic.messages.at(-1).content[0].type, 'tool_result');
  const gemini = providerPayload('gemini', messages, true);
  assert.equal(gemini.contents.at(-1).parts[0].functionResponse.name, 'read_file');
  assert.equal(JSON.stringify(gemini).includes('additionalProperties'), false);

  let called = false;
  await assert.rejects(
    () => postModelRequest({ path: 'https://api.openai.com/v1/chat/completions', headers: { 'x-api-key': secret }, body: '{}' }, {
      fetchImpl() { called = true; throw new Error('should not send the key'); },
    }),
    /key-destination/,
  );
  assert.equal(called, false);
});

test('stream parsers assemble split tool calls from each provider', () => {
  const openai = createStreamParser('openai');
  assert.deepEqual(openai.push('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"write_file","arguments":""}}]}}]}\n\n'), {
    text: '',
    toolCalls: [{ id: 'c1', name: 'write_file', arguments: '{}' }],
  });
  const split = '{"path":"index.html","content":"<p>next</p>"}';
  const firstArguments = `data: {"choices":[{"delta":{"content":"好，","tool_calls":[{"index":0,"function":{"arguments":${JSON.stringify(split.slice(0, 12))}}}]}}]}\n\n`;
  const secondArguments = `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":${JSON.stringify(split.slice(12))}}}]}}]}\n\n`;
  openai.push(firstArguments);
  const cut = Math.floor(secondArguments.length / 2);
  openai.push(secondArguments.slice(0, cut));
  openai.push(secondArguments.slice(cut));
  const finished = openai.finish();
  assert.equal(finished.text, '好，');
  assert.equal(finished.toolCalls[0].arguments, split);

  const anthropic = createStreamParser('anthropic');
  anthropic.push('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"read_file","input":{}}}\n\n');
  anthropic.push('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"index.html\\"}"}}\n\n');
  anthropic.push('event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n');
  const anthropicDone = anthropic.finish();
  anthropic.push('event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"改完了"}}\n\n');
  assert.equal(anthropic.finish().text, '改完了');
  assert.equal(anthropic.finish().toolCalls[0].name, 'read_file');
  assert.equal(anthropicDone.toolCalls[0].arguments, '{"path":"index.html"}');

  const gemini = createStreamParser('gemini');
  gemini.push('data: {"candidates":[{"content":{"parts":[{"text":"好"}]}}]}\n\n');
  const geminiDone = gemini.finish();
  gemini.push('data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"list_files","args":{}}}]}}]}\n\n');
  assert.equal(geminiDone.text, '好');
  assert.equal(gemini.finish().toolCalls[0].name, 'list_files');
  assert.deepEqual(parseComplete('openai', JSON.stringify({
    choices: [{ message: { content: 'done', tool_calls: [{ id: 'c9', function: { name: 'list_files', arguments: '{}' } }] } }],
  })).toolCalls[0].name, 'list_files');
});

test('a turn writes the draft, refreshes through the same preview, and only calls this site', async () => {
  const source = draft();
  const calls = [];
  const writes = [];
  let step = 0;
  const request = async spec => {
    calls.push(spec);
    step += 1;
    if (step === 1) {
      const args = JSON.stringify({ path: 'index.html', content: '<!doctype html><h1>改好了</h1>' });
      const sse = [
        `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"write_file","arguments":${JSON.stringify(args.slice(0, 20))}}}]}}]}`,
        '',
        `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":${JSON.stringify(args.slice(20))}}}]}}]}`,
        '',
        'data: [DONE]',
        '',
      ].join('\n');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response('data: {"choices":[{"delta":{"content":"已改好。"}}]}\n\ndata: [DONE]\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  const result = await runAgentTurn({
    draft: source,
    history: [{ role: 'user', content: '把标题改成改好了' }],
    profile: profile(),
    request,
    onDraft: next => writes.push(decode(next.files[0].data)),
  });
  assert.equal(calls.length, 2);
  assert.equal(calls.every(spec => spec.path === '/api/model'), true);
  assert.equal(calls.every(spec => spec.headers['x-api-key'] === secret && !spec.body.includes(secret)), true);
  assert.equal(calls[1].body.includes('write_file'), true);
  assert.deepEqual(writes, ['<!doctype html><h1>改好了</h1>']);
  assert.equal(decode(source.files[0].data), '<!doctype html><h1>Tide</h1>');
  assert.match(buildPreviewDocument(result.draft.files, result.draft.entry), /改好了/);
  assert.equal(result.history.at(-1).content, '已改好。');
  assert.equal(result.truncated, false);

  const stopped = await runAgentTurn({
    draft: source,
    history: [{ role: 'user', content: '再改一次' }],
    profile: profile(),
    maxRounds: 1,
    request: async () => new Response('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c2","function":{"name":"list_files","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    }),
  });
  assert.equal(stopped.truncated, true);
  assert.equal(decode(stopped.draft.files[0].data), '<!doctype html><h1>Tide</h1>');

  const explained = explainModelError({
    status: 400,
    detail: JSON.stringify({ error: { message: `bad ${secret}` } }),
  }, secret);
  assert.equal(explained.includes(secret), false);
  assert.match(explained, /模型没有完成/);
  assert.equal(explainModelError({ code: 'private-address' }, secret), '这个地址指向内网或本机，不能用。');
  assert.equal(explainModelError({ status: 401, detail: secret }, secret), '密钥被拒绝了。请检查密钥和模型编号。');
});
