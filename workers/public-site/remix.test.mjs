import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { unzip } from './unzip.mjs';
import { zipStore } from './zip-store.mjs';
import {
  addFile, chooseDraft, createDraft, memoryRepository, removeFile, withFileText,
} from './drafts.mjs';
import { buildPreviewDocument, previewSandbox, rewriteResourceReferences } from './preview.mjs';

const here = import.meta.dirname;
const encode = text => new TextEncoder().encode(text);
const decode = bytes => new TextDecoder().decode(bytes);

test('a draft is a copy, and a second draft stays untouched', async () => {
  const source = encode('<h1>Tide</h1>');
  const draft = createDraft({
    id: 'draft-a',
    templateId: 'tidebreaker',
    title: 'Tidebreaker 的草稿',
    entry: 'index.html',
    files: [{ name: 'index.html', data: source }, { name: 'cover.webp', data: Uint8Array.from([1, 2, 3]) }],
    now: 10,
  });
  source[0] = 0;
  assert.equal(draft.files[0].data[0], encode('<h1>Tide</h1>')[0]);

  const edited = withFileText(draft, 'index.html', '<h1>Edited</h1>', 20);
  assert.equal(decode(draft.files[0].data), '<h1>Tide</h1>');
  assert.equal(decode(edited.files[0].data), '<h1>Edited</h1>');
  assert.equal(edited.files[1].data, draft.files[1].data);

  const other = createDraft({
    id: 'draft-b',
    templateId: 'tidebreaker',
    title: '另一份',
    entry: 'index.html',
    files: [{ name: 'index.html', data: encode('other') }],
    now: 11,
  });
  const repo = memoryRepository();
  await repo.put(draft);
  await repo.put(other);
  await repo.put(edited);
  assert.equal(decode((await repo.get('draft-b')).files[0].data), 'other');
  assert.equal(decode((await repo.get('draft-a')).files[0].data), '<h1>Edited</h1>');
  const loaded = await repo.get('draft-a');
  loaded.files[0].data[0] = 9;
  assert.notEqual((await repo.get('draft-a')).files[0].data[0], 9);

  const added = addFile(edited, 'notes/readme.txt', 'hello', 30);
  assert.equal(added.files.length, 3);
  assert.throws(() => removeFile(added, 'index.html'), /entry-protected/);
  assert.equal(removeFile(added, 'notes/readme.txt').files.some(file => file.name === 'notes/readme.txt'), false);
  assert.throws(() => addFile(added, '../secret.txt', 'no'), /unsafe-path/);
});

test('opening a studio address resumes that draft and does not invent a missing one', () => {
  const older = { id: 'old', templateId: 'tidebreaker', updatedAt: 1 };
  const newer = { id: 'new', templateId: 'tidebreaker', updatedAt: 5 };
  const foreign = { id: 'other', templateId: 'comet-guard', updatedAt: 9 };
  assert.equal(chooseDraft([], 'tidebreaker', '').action, 'create');
  assert.equal(chooseDraft([older, newer, foreign], 'tidebreaker', '').draft.id, 'new');
  assert.equal(chooseDraft([older, newer], 'tidebreaker', 'old').draft.id, 'old');
  assert.equal(chooseDraft([older, newer], 'tidebreaker', 'gone').action, 'missing');
  assert.equal(chooseDraft([foreign], 'tidebreaker', 'other').action, 'missing');
});

test('preview rewrites real file paths, keeps dynamic paths, and stays off the parent origin', () => {
  assert.equal(previewSandbox.includes('allow-same-origin'), false);
  assert.equal(previewSandbox.includes('allow-scripts'), true);
  const html = buildPreviewDocument([
    {
      name: 'index.html',
      data: encode('<!doctype html><html><head><style>.art{background:url(\'./cover.webp\')}</style></head><body><img src="./cover.webp"><script src="./app.js"></script><script>im.src=\'./assets/\'+file</script></body></html>'),
    },
    { name: 'cover.webp', data: Uint8Array.from([1, 2, 3, 4]) },
    { name: 'assets/boat.webp', data: Uint8Array.from([5, 6]) },
    { name: 'app.js', data: encode('console.log("app")') },
  ], 'index.html');
  assert.match(html, /url\('data:image\/webp;base64,/);
  assert.doesNotMatch(html, /url\('\.\/cover\.webp'\)/);
  assert.match(html, /console\.log\("app"\)/);
  assert.doesNotMatch(html, /src="\.\/app\.js"/);
  assert.match(html, /im\.src='\.\/assets\/'\+file/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /connect-src data: blob:/);
  assert.doesNotMatch(html, /allow-same-origin/);
  assert.doesNotMatch(html, /parent\.document|top\.location/);
  assert.equal(html.includes('/games/'), false);
  assert.ok(html.indexOf('const files') < html.indexOf('console.log'));
  assert.equal(rewriteResourceReferences('im.src=\'./assets/\'+file', new Map([['assets/boat.webp', 'data:image/webp;base64,abc']])), 'im.src=\'./assets/\'+file');
});

test('a downloaded draft zip contains only that draft', async () => {
  const packed = zipStore([
    { name: 'index.html', data: encode('<p>mine</p>') },
    { name: 'assets/note.txt', data: encode('hello') },
  ]);
  const files = await unzip(packed);
  assert.deepEqual(files.map(file => file.name), ['index.html', 'assets/note.txt']);
  assert.equal(decode(files[0].data), '<p>mine</p>');
  assert.equal(decode(files[1].data), 'hello');
  assert.throws(() => zipStore([{ name: '../secret.txt', data: encode('no') }]), /unsafe-path/);
});

test('the remix page is sandboxed and the play page is unchanged', async () => {
  const remix = await readFile(path.join(here, 'site/remix.html'), 'utf8');
  const player = await readFile(path.join(here, 'site/player.html'), 'utf8');
  const gallery = await readFile(path.join(here, 'site/site.js'), 'utf8');
  assert.match(remix, /sandbox="allow-scripts allow-pointer-lock"/);
  assert.match(remix, /lang="zh-CN"/);
  assert.doesNotMatch(remix, /allow-same-origin/);
  assert.match(player, /sandbox="allow-scripts allow-same-origin/);
  assert.match(gallery, /\/remix\//);
  assert.match(gallery, /开发/);
  const home = await readFile(path.join(here, 'site/index.html'), 'utf8');
  assert.match(home, /model key/i);
  assert.match(remix, /data-pane="agent"/);
  assert.match(remix, /密钥只留在这台浏览器/);
  assert.doesNotMatch(remix, /api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com/);
  const assistant = await readFile(path.join(here, 'site/assistant.js'), 'utf8');
  const agent = await readFile(path.join(here, 'agent.mjs'), 'utf8');
  const build = await readFile(path.join(here, 'build.mjs'), 'utf8');
  assert.match(assistant, /runAgentTurn/);
  assert.doesNotMatch(assistant, /api\.openai\.com|api\.anthropic\.com/);
  assert.match(agent, /\/api\/model/);
  assert.doesNotMatch(agent, /api\.openai\.com/);
  for (const name of ['assistant.js', 'agent.mjs', 'models.mjs', 'model-proxy.mjs']) assert.match(build, new RegExp(name));
});
