import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zip } from '../../scripts/zip.mjs';
import { bundleOrigin, bundlePrefix } from './constants.mjs';
import { buildPublicSite, isLfsPointer } from './build.mjs';
import worker, { clearCatalogCache } from './index.ts';
import { safeZipPath, unzip } from './unzip.mjs';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const sha = 'a'.repeat(64);

test('unzip reads deflated files and rejects unsafe paths', async () => {
  const archive = zip([
    { name: 'index.html', data: Buffer.from('<!doctype html><title>ok</title>') },
    { name: 'assets/note.txt', data: Buffer.from('hello hello hello '.repeat(20)) },
    { name: 'assets/', data: Buffer.alloc(0) },
  ], { deflate: true });
  const files = await unzip(archive);
  assert.deepEqual(files.map(file => file.name), ['index.html', 'assets/note.txt']);
  assert.equal(new TextDecoder().decode(files[1].data), 'hello hello hello '.repeat(20));
  await assert.rejects(() => unzip(zip([{ name: '../secret.txt', data: Buffer.from('no') }])));
  await assert.rejects(() => unzip(zip([{ name: '/etc/passwd', data: Buffer.from('no') }])));
  assert.equal(safeZipPath('assets/./cover.webp'), 'assets/cover.webp');
  assert.equal(isLfsPointer(Buffer.from('version https://git-lfs.github.com/spec/v1\noid sha256:abc\n')), true);
  assert.equal(isLfsPointer(Buffer.from('<!doctype html>')), false);
});

test('build refuses an LFS pointer and publishes a real catalog', async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'opengame-fixture-'));
  const broken = path.join(fixture, 'templates/games/demo');
  await mkdir(broken, { recursive: true });
  await writeFile(path.join(broken, 'game.json'), JSON.stringify({ id: 'demo', title: 'Demo' }));
  await writeFile(path.join(broken, 'index.html'), 'version https://git-lfs.github.com/spec/v1\n');
  await writeFile(path.join(fixture, 'templates/game-downloads.json'), JSON.stringify({ schemaVersion: 1, games: {} }));
  await assert.rejects(() => buildPublicSite({ root: fixture, outDir: path.join(fixture, 'out') }), /Missing LFS bytes/);
  await rm(fixture, { recursive: true, force: true });

  const outDir = await mkdtemp(path.join(tmpdir(), 'opengame-public-'));
  const summary = await buildPublicSite({ root: repoRoot, outDir });
  const catalog = JSON.parse(await readFile(path.join(outDir, 'catalog.json'), 'utf8'));
  const ids = (await readdir(path.join(repoRoot, 'templates/games'))).filter(id => !id.startsWith('.'));
  assert.equal(summary.games, ids.length);
  assert.equal(catalog.games.length, ids.length);
  assert.equal(summary.staticGames, catalog.games.filter(game => game.mode === 'static').length);
  assert.ok(summary.staticGames > 0);
  assert.ok(summary.bundleGames > 0);
  const tidebreaker = catalog.games.find(game => game.id === 'tidebreaker');
  const hosted = catalog.games.find(game => game.id === 'gold-miner');
  assert.equal(tidebreaker.mode, 'static');
  assert.ok(tidebreaker.files.includes('index.html'));
  assert.equal(hosted.files, undefined);
  assert.equal(hosted.mode, 'bundle');
  assert.equal(hosted.sha256.length, 64);
  assert.equal(await stat(path.join(outDir, 'games/tidebreaker/index.html')).then(info => info.isFile()), true);
  const artwork = await readFile(path.join(repoRoot, 'templates/games/comet-guard/assets/interceptor.webp'));
  if (isLfsPointer(artwork)) {
    assert.ok(summary.skippedLfs > 0);
    await assert.rejects(() => stat(path.join(outDir, 'games/comet-guard/assets/interceptor.webp')));
  }
  await assert.rejects(() => stat(path.join(outDir, 'games/gold-miner/index.html')));
  assert.equal(await stat(path.join(outDir, hosted.cover.slice(1))).then(info => info.isFile()), true);
  const css = await readFile(path.join(outDir, 'site.css'), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
  assert.match(await readFile(path.join(outDir, 'index.html'), 'utf8'), /data-motion-ui/);
  const remix = await readFile(path.join(outDir, 'remix.html'), 'utf8');
  assert.match(remix, /sandbox="allow-scripts allow-pointer-lock"/);
  assert.doesNotMatch(remix, /allow-same-origin/);
  assert.match(await readFile(path.join(outDir, 'player.html'), 'utf8'), /allow-same-origin/);
  await rm(outDir, { recursive: true, force: true });
});

test('the worker serves the player, static assets, and only published bundles', async () => {
  clearCatalogCache();
  const catalog = JSON.stringify({ games: [
    { id: 'gold-miner', mode: 'bundle', sha256: sha, bytes: 5 },
    { id: 'tidebreaker', mode: 'static' },
  ] });
  const files = new Map([
    ['/catalog.json', catalog],
    ['/player.html', '<!doctype html><title>Play</title>'],
    ['/remix.html', '<!doctype html><title>开发</title>'],
    ['/404.html', '<!doctype html><title>Missing</title>'],
    ['/games/tidebreaker/index.html', '<!doctype html><title>Tidebreaker</title>'],
  ]);
  const env = { ASSETS: { async fetch(request) {
    const body = files.get(new URL(request.url).pathname);
    return body == null ? new Response('missing', { status: 404 }) : new Response(body);
  } } };
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init]);
    if (String(url).endsWith('/redirect.zip')) return new Response(null, { status: 302, headers: { location: 'https://example.invalid/zip' } });
    return new Response('hello', { status: 200, headers: { 'content-type': 'application/zip' } });
  };
  try {
    const player = await worker.fetch(new Request('https://game.loohcs.com/play/tidebreaker'), env);
    assert.equal(player.status, 200);
    const playerHtml = await player.text();
    assert.match(playerHtml, /property="og:url" content="https:\/\/game\.loohcs\.com\/play\/tidebreaker"/);
    assert.match(playerHtml, /tidebreaker/);
    assert.equal(player.headers.get('cache-control'), 'no-store');

    const remix = await worker.fetch(new Request('https://game.loohcs.com/remix/tidebreaker'), env);
    assert.equal(remix.status, 200);
    const remixHtml = await remix.text();
    assert.match(remixHtml, /开发/);
    assert.match(remixHtml, /property="og:url" content="https:\/\/game\.loohcs\.com\/remix\/tidebreaker"/);
    assert.equal(remix.headers.get('cache-control'), 'no-store');
    const remixPost = await worker.fetch(new Request('https://game.loohcs.com/remix/tidebreaker', { method: 'POST' }), env);
    assert.equal(remixPost.status, 405);

    const asset = await worker.fetch(new Request('https://game.loohcs.com/games/tidebreaker/index.html'), env);
    assert.equal(await asset.text(), '<!doctype html><title>Tidebreaker</title>');

    const missing = await worker.fetch(new Request('https://game.loohcs.com/missing'), env);
    assert.equal(missing.status, 404);
    assert.match(await missing.text(), /Missing/);

    const blocked = await worker.fetch(new Request(`https://game.loohcs.com/catalog-bundles/${'b'.repeat(64)}.zip`), env);
    assert.equal(blocked.status, 404);
    assert.equal(calls.length, 0);

    const posted = await worker.fetch(new Request(`https://game.loohcs.com/catalog-bundles/${sha}.zip`, { method: 'POST' }), env);
    assert.equal(posted.status, 405);

    const proxied = await worker.fetch(new Request(`https://game.loohcs.com/catalog-bundles/${sha}.zip`), env);
    assert.equal(proxied.status, 200);
    assert.equal(await proxied.text(), 'hello');
    assert.equal(calls[0][0], `${bundleOrigin}/${bundlePrefix}${sha}.zip`);
    assert.equal(calls[0][1].redirect, 'manual');

    globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: 'https://example.invalid/zip' } });
    clearCatalogCache();
    const redirected = await worker.fetch(new Request(`https://game.loohcs.com/catalog-bundles/${sha}.zip`), env);
    assert.equal(redirected.status, 502);
  } finally {
    globalThis.fetch = original;
    clearCatalogCache();
  }
});

test('a published catalog bundle unzips to a playable page', async () => {
  const index = JSON.parse(await readFile(path.join(repoRoot, 'templates/game-downloads.json'), 'utf8'));
  const lock = index.games['gold-miner'];
  const response = await fetch(`${bundleOrigin}/${bundlePrefix}${lock.sha256}.zip`);
  assert.equal(response.status, 200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.equal(bytes.byteLength, lock.bytes);
  const files = await unzip(bytes);
  assert.ok(files.some(file => file.name === 'index.html'));
  assert.ok(files.every(file => !file.name.split('/').includes('..')));
});
