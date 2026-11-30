import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import worker, { clearCatalogCache } from './index.ts';
import { formatBits, qrMatrix, qrSvg } from './qr.mjs';
import {
  applyShareMeta, containsSecret, gameShareMeta, isWeChatBrowser, parseSharePayload,
  shareActions, shareErrorText, snapshotFromDraft, wechatGuide, maxShareBytes,
} from './share.mjs';
import { maxPublishesPerHour, matchShareRoute, shareStorageReady } from './shares.mjs';

const origin = 'https://share.example';
const png = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));

function bindings() {
  const kv = new Map();
  const objects = new Map();
  return {
    kv,
    objects,
    SHARES: {
      async get(key) { return kv.has(key) ? kv.get(key) : null; },
      async put(key, value) { kv.set(key, String(value)); },
    },
    SHARE_BUCKET: {
      async put(key, value) {
        const bytes = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value);
        objects.set(key, bytes);
      },
      async get(key) {
        const bytes = objects.get(key);
        if (!bytes) return null;
        return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      },
    },
  };
}

function envWith(store, files) {
  return {
    ...store,
    ASSETS: { async fetch(request) {
      const body = files.get(new URL(request.url).pathname);
      return body == null ? new Response('missing', { status: 404 }) : new Response(body, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    } },
  };
}

const pages = new Map([
  ['/index.html', '<!DOCTYPE html><html><head><title>Old</title><meta name="description" content="old"></head><body>gallery</body></html>'],
  ['/player.html', '<!DOCTYPE html><html><head><title>Play</title></head><body><button id="player-share" hidden>分享</button></body></html>'],
  ['/remix.html', '<!DOCTYPE html><html><head><title>开发</title></head><body><button id="studio-share">分享</button></body></html>'],
  ['/share.html', '<!DOCTYPE html><html lang="zh-CN"><head><title>作品</title></head><body><p>拿到这个链接的人都可以玩。</p><iframe sandbox="allow-scripts allow-pointer-lock"></iframe></body></html>'],
  ['/404.html', '<!DOCTYPE html><title>Missing</title>'],
  ['/catalog.json', JSON.stringify({ games: [{
    id: 'tidebreaker',
    title: 'Tidebreaker',
    description: 'Hold the line.',
    cover: '/games/tidebreaker/cover.webp',
    i18n: { 'zh-CN': { title: '破潮者', description: '守住这道浪。' } },
    mode: 'static',
  }] })],
]);

function page(store = {}) {
  clearCatalogCache();
  return envWith(store, pages);
}

function payload(extra = {}) {
  return {
    title: '破潮者的草稿',
    description: '守住这道浪。',
    templateId: 'tidebreaker',
    entry: 'index.html',
    files: [
      { path: 'index.html', text: '<!doctype html><title>Hello</title><canvas></canvas>' },
      { path: 'cover.png', base64: Buffer.from(png).toString('base64') },
    ],
    ...extra,
  };
}

async function publish(env, body, headers = {}) {
  return worker.fetch(new Request(`${origin}/api/shares`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }), env);
}

test('share links, WeChat guidance, and page meta stay explicit', () => {
  const actions = shareActions({
    title: '破潮者',
    text: '守住这道浪。',
    url: `${origin}/play/tidebreaker`,
    image: `${origin}/games/tidebreaker/cover.webp`,
  });
  assert.deepEqual(actions.map(action => action.id), ['weibo', 'qq', 'x', 'facebook', 'whatsapp', 'telegram', 'email']);
  assert.match(actions.find(action => action.id === 'weibo').href, /^https:\/\/service\.weibo\.com\/share\/share\.php\?/);
  assert.match(actions.find(action => action.id === 'qq').href, /^https:\/\/connect\.qq\.com\/widget\/shareqq\//);
  assert.match(actions.find(action => action.id === 'x').href, /^https:\/\/twitter\.com\/intent\/tweet\?/);
  assert.match(actions.find(action => action.id === 'facebook').href, /^https:\/\/www\.facebook\.com\/sharer\/sharer\.php\?/);
  assert.match(actions.find(action => action.id === 'whatsapp').href, /^https:\/\/wa\.me\/\?text=/);
  assert.match(actions.find(action => action.id === 'telegram').href, /^https:\/\/t\.me\/share\/url\?/);
  assert.match(actions.find(action => action.id === 'email').href, /^mailto:\?subject=/);
  assert.match(actions.find(action => action.id === 'weibo').href, /play%2Ftidebreaker/);
  assert.equal(actions.some(action => /weixin:|openTag|wx-open/i.test(action.href)), false);

  assert.equal(isWeChatBrowser('Mozilla MicroMessenger/8.0'), true);
  assert.equal(isWeChatBrowser('Mozilla Chrome'), false);
  const inside = wechatGuide(true);
  assert.match(inside, /朋友圈/);
  assert.match(inside, /长按/);
  assert.match(inside, /好友/);
  assert.match(inside, /不能替你打开/);
  assert.match(wechatGuide(false), /海报/);
  assert.match(shareErrorText('secret-rejected'), /密钥/);
  assert.match(shareErrorText('storage-unconfigured'), /下载/);

  const meta = gameShareMeta(JSON.parse(pages.get('/catalog.json')).games[0], origin, 'play');
  const html = applyShareMeta('<!DOCTYPE html><html><head><title>Play</title><meta name="description" content="old"></head><body></body></html>', meta);
  assert.match(html, /<title>破潮者 · OpenGame<\/title>/);
  assert.match(html, /property="og:description" content="守住这道浪。"/);
  assert.match(html, /property="og:image" content="https:\/\/share\.example\/games\/tidebreaker\/cover\.webp"/);
  assert.match(html, /property="og:url" content="https:\/\/share\.example\/play\/tidebreaker"/);
  assert.equal(html.match(/name="description"/g).length, 1);
  assert.match(applyShareMeta('<title>x</title>', { title: 'A <script>', description: 'b', url: `${origin}/`, image: '' }), /A &lt;script&gt;/);
});

test('a share symbol can be drawn for a public URL', () => {
  assert.equal(formatBits(0), 0x5412);
  const url = `${origin}/play/tidebreaker`;
  const matrix = qrMatrix(url);
  assert.equal(matrix.length, matrix[0].length);
  assert.equal(matrix[0][0], true);
  assert.equal(matrix[1][1], false);
  assert.equal(matrix[3][3], true);
  const svg = qrSvg(url);
  assert.match(svg, /<svg/);
  assert.match(svg, /fill="#000000"/);
  assert.match(svg, /fill="#ffffff"/);
  assert.equal(svg.includes(url), false);
});

test('the worker adds Open Graph tags for the gallery, a game, and the remix page', async () => {
  const env = page();
  const home = await worker.fetch(new Request(`${origin}/`), env);
  const homeHtml = await home.text();
  assert.equal(home.status, 200);
  assert.match(homeHtml, /property="og:url" content="https:\/\/share\.example\/"/);
  assert.match(homeHtml, /property="og:title" content="Play mini-games · OpenGame"/);
  assert.match(homeHtml, /gallery/);

  const play = await worker.fetch(new Request(`${origin}/play/tidebreaker`), env);
  const playHtml = await play.text();
  assert.match(playHtml, /property="og:title" content="破潮者 · OpenGame"/);
  assert.match(playHtml, /property="og:image" content="https:\/\/share\.example\/games\/tidebreaker\/cover\.webp"/);
  assert.match(playHtml, /id="player-share"/);

  const remix = await worker.fetch(new Request(`${origin}/remix/tidebreaker`), env);
  const remixHtml = await remix.text();
  assert.match(remixHtml, /破潮者 · 开发 · OpenGame/);
  assert.match(remixHtml, /property="og:url" content="https:\/\/share\.example\/remix\/tidebreaker"/);
  assert.match(remixHtml, /id="studio-share"/);
});

test('publish rejects a missing binding, secrets, oversized snapshots, and unsafe paths', async () => {
  const missing = await publish(page(), payload());
  assert.equal(missing.status, 503);
  const missingBody = await missing.json();
  assert.equal(missingBody.error, 'storage-unconfigured');
  assert.match(missingBody.message, /SHARES/);
  assert.match(missingBody.message, /SHARE_BUCKET/);
  assert.equal(shareStorageReady({}), false);

  const store = bindings();
  const env = page(store);
  const secretFile = await publish(env, payload({
    files: [{ path: 'index.html', text: '<!doctype html><title>x</title><script>const apiKey = "sk-abcdefghijklmnopqrstuvwxyz";</script>' }],
  }));
  assert.equal(secretFile.status, 400);
  assert.equal((await secretFile.json()).error, 'secret-rejected');

  const secretField = await publish(env, { ...payload(), apiKey: 'sk-abcdefghijklmnopqrstuvwxyz' });
  assert.equal(secretField.status, 400);
  assert.equal((await secretField.json()).error, 'secret-rejected');

  const secretName = await publish(env, payload({
    files: [
      { path: 'index.html', text: '<!doctype html><title>x</title>' },
      { path: '.env', text: 'OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz' },
    ],
  }));
  assert.equal(secretName.status, 400);
  assert.equal((await secretName.json()).error, 'secret-rejected');

  const profiles = await publish(env, payload({
    files: [{ path: 'models.json', text: JSON.stringify({ provider: 'openai', apiKey: 'sk-abcdefghijklmnopqrstuvwxyz' }) }],
  }));
  assert.equal(profiles.status, 400);

  assert.equal(containsSecret('plain game code'), false);
  await assert.rejects(async () => parseSharePayload(payload({
    files: [{ path: 'index.html', text: 'x'.repeat(maxShareBytes + 1) }],
  })), { code: 'too-large' });
  const oversized = await publish(env, payload({
    files: [{ path: 'index.html', text: `<!doctype html>${'x'.repeat(maxShareBytes)}` }],
  }));
  assert.equal(oversized.status, 413);

  const escaped = await publish(env, payload({
    files: [{ path: '../secret.txt', text: 'no' }],
  }));
  assert.equal(escaped.status, 400);
  assert.equal((await escaped.json()).error, 'invalid-snapshot');

  const foreign = await publish(env, payload(), { origin: 'https://evil.example' });
  assert.equal(foreign.status, 403);
  assert.equal([...store.kv.keys()].some(key => key.startsWith('share:')), false);
  assert.equal(store.objects.size, 0);
  assert.equal([...store.kv.values()].join('').includes('sk-'), false);
});

test('a published remix is playable at /s/<id> and can be shared without its secrets', async () => {
  const store = bindings();
  const env = page(store);
  const original = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('publish must not fetch an arbitrary URL'); };
  let created;
  try {
    const response = await publish(env, payload({ title: 'Hello <script>alert(1)</script>' }));
    assert.equal(response.status, 201);
    created = await response.json();
  } finally {
    globalThis.fetch = original;
  }
  assert.match(created.url, /^https:\/\/share\.example\/s\/[A-Za-z0-9_-]{22}$/);
  assert.equal(created.image, `${created.url}/cover`);
  const id = created.id;
  const stored = [...store.kv.values(), ...[...store.objects.values()].map(bytes => new TextDecoder().decode(bytes))].join('\n');
  assert.equal(stored.includes('sk-'), false);
  assert.equal(stored.includes('apiKey'), false);
  assert.equal([...store.objects.keys()].every(key => key.startsWith(`shares/${id}/`)), true);

  const pageResponse = await worker.fetch(new Request(created.url), env);
  assert.equal(pageResponse.status, 200);
  const html = await pageResponse.text();
  assert.match(html, /property="og:title" content="Hello &lt;script&gt;alert\(1\)&lt;\/script&gt; · OpenGame"/);
  assert.match(html, /property="og:url" content="https:\/\/share\.example\/s\//);
  assert.match(html, /property="og:image" content="https:\/\/share\.example\/s\/[A-Za-z0-9_-]{22}\/cover"/);
  assert.match(html, /拿到这个链接的人都可以玩/);
  assert.match(html, /sandbox="allow-scripts allow-pointer-lock"/);
  assert.doesNotMatch(html, /allow-same-origin/);
  assert.equal(html.includes('<script>alert(1)</script>'), false);

  const meta = await worker.fetch(new Request(`${origin}/api/shares/${id}`), env);
  const manifest = await meta.json();
  assert.equal(manifest.entry, 'index.html');
  assert.deepEqual(manifest.files.map(file => file.path).sort(), ['cover.png', 'index.html']);
  assert.equal(JSON.stringify(manifest).includes('sk-'), false);

  const file = await worker.fetch(new Request(`${origin}/s/${id}/files/index.html`), env);
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-security-policy'), /sandbox/);
  assert.match(file.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(await file.text(), '<!doctype html><title>Hello</title><canvas></canvas>');

  const cover = await worker.fetch(new Request(`${origin}/s/${id}/cover`), env);
  assert.equal(cover.headers.get('content-type'), 'image/png');
  assert.equal((await cover.arrayBuffer()).byteLength, png.byteLength);

  const traversal = await worker.fetch(new Request(`${origin}/s/${id}/files/..%2F..%2Fsecret.txt`), env);
  assert.equal(traversal.status, 404);
  const outside = await worker.fetch(new Request(`${origin}/s/${id}/files/https%3A%2F%2Fevil.example%2Fsecret`), env);
  assert.equal(outside.status, 404);
  assert.equal((await worker.fetch(new Request(`${origin}/s/${'a'.repeat(22)}`), env)).status, 404);

  const draft = snapshotFromDraft({
    templateId: 'tidebreaker',
    title: '草稿',
    entry: 'index.html',
    files: [{ name: 'index.html', data: new TextEncoder().encode('<!doctype html><title>ok</title>') }],
  });
  assert.equal(Object.hasOwn(draft, 'apiKey'), false);
  assert.equal(draft.files.some(file => file.base64), false);
  await assert.rejects(async () => snapshotFromDraft({
    templateId: 'tidebreaker',
    title: '草稿',
    entry: 'index.html',
    files: [{ name: 'index.html', data: new TextEncoder().encode('OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz') }],
  }), { code: 'secret-rejected' });
});

test('publish rate limit and share routes stay closed', async () => {
  const store = bindings();
  const env = page(store);
  for (let index = 0; index < maxPublishesPerHour; index += 1) {
    const response = await publish(env, payload({ title: `作品${index}` }));
    assert.equal(response.status, 201);
  }
  const limited = await publish(env, payload({ title: '再来一个' }));
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, 'rate-limited');
  assert.equal(matchShareRoute('/play/tidebreaker'), null);
  assert.equal((await worker.fetch(new Request(`${origin}/api/shares`, { method: 'GET' }), env)).status, 405);
});

test('a hosted poster is a real png URL for the phone album', async () => {
  const missing = await worker.fetch(new Request(`${origin}/api/posters`, {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: png,
  }), page());
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).error, 'storage-unconfigured');

  const store = bindings();
  const env = page(store);
  const textBody = await worker.fetch(new Request(`${origin}/api/posters`, {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: 'not-a-png',
  }), env);
  assert.equal(textBody.status, 400);
  assert.equal((await textBody.json()).error, 'invalid-poster');

  const created = await worker.fetch(new Request(`${origin}/api/posters`, {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: png,
  }), env);
  assert.equal(created.status, 201);
  const posted = await created.json();
  assert.match(posted.url, /^https:\/\/share\.example\/posters\/[A-Za-z0-9_-]{22}\.png$/);
  const image = await worker.fetch(new Request(posted.url), env);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.match(image.headers.get('content-disposition'), /^inline;/);
  assert.equal(new Uint8Array(await image.arrayBuffer()).byteLength, png.byteLength);
  const stored = [...store.objects.values()].map(bytes => new TextDecoder('utf-8', { fatal: false }).decode(bytes)).join('\n');
  assert.equal(stored.includes('sk-'), false);
  assert.equal(stored.includes('apiKey'), false);
  assert.equal((await worker.fetch(new Request(`${origin}/posters/${'b'.repeat(22)}.png`), env)).status, 404);
});

test('the play page initializes share state before the loader assigns it', async () => {
  const source = await readFile(new URL('./site/site.js', import.meta.url), 'utf8');
  const start = source.indexOf('function initPlayer');
  const open = source.indexOf('async function open', start);
  const assign = source.indexOf('shareTarget = {', start);
  assert.ok(start >= 0 && open > start && assign > open);
  assert.ok(source.indexOf('let shareTarget', start) < open);
  assert.ok(source.indexOf('const shareButton', start) < open);
  assert.equal(source.indexOf('let shareTarget', open), -1);
  assert.equal(source.indexOf('const shareButton', open), -1);
});

test('the pages expose one share control', async () => {
  const gallery = await readFile(new URL('./site/index.html', import.meta.url), 'utf8');
  const player = await readFile(new URL('./site/player.html', import.meta.url), 'utf8');
  const remix = await readFile(new URL('./site/remix.html', import.meta.url), 'utf8');
  const share = await readFile(new URL('./site/share.html', import.meta.url), 'utf8');
  const ui = await readFile(new URL('./site/share-ui.js', import.meta.url), 'utf8');
  const studio = await readFile(new URL('./site/studio.js', import.meta.url), 'utf8');
  assert.match(gallery, /id="gallery-share"[^>]*>分享</);
  assert.doesNotMatch(gallery, />转发</);
  assert.match(player, />分享</);
  assert.match(remix, />分享</);
  assert.match(share, />分享</);
  assert.match(ui, /heading\.textContent = '分享'/);
  assert.match(player, /id="player-share"/);
  assert.match(remix, /id="studio-share"/);
  assert.match(share, /id="share-button"/);
  assert.match(share, /拿到这个链接的人都可以玩/);
  assert.match(ui, /navigator\.share/);
  assert.match(ui, /wechatGuide/);
  assert.match(ui, /保存海报/);
  assert.match(ui, /分享海报/);
  assert.match(ui, /发布当前草稿/);
  assert.doesNotMatch(ui, /weixin:|wx-open-launch|openTag/i);
  assert.match(studio, /snapshotFromDraft/);
  assert.doesNotMatch(studio, /opengame-models/);
});
