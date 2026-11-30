import { bundleOrigin, bundlePrefix, bundleRoute, maxBundleBytes } from './constants.mjs';
import { handleModelProxy } from './model-proxy.mjs';
import { applyShareMeta, gameShareMeta, homeShareMeta } from './share.mjs';
import { handlePosterRequest } from './posters.mjs';
import { handleShareRequest } from './shares.mjs';

export interface CatalogGame {
  id: string;
  mode: 'static' | 'bundle';
  sha256?: string;
  bytes?: number;
}

export interface Catalog {
  games: CatalogGame[];
}

export interface Env {
  ASSETS: { fetch(input: Request): Promise<Response> };
  SHARES?: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  };
  SHARE_BUCKET?: {
    get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
    put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<void>;
  };
}

const catalogs = new Map<string, Promise<Catalog>>();
const playerPath = /^\/play\/([A-Za-z0-9][A-Za-z0-9_-]{0,100})\/?$/;
const remixPath = /^\/remix\/([A-Za-z0-9][A-Za-z0-9_-]{0,100})\/?$/;
const bundlePath = new RegExp(`^${bundleRoute}([a-f0-9]{64})\\.zip$`);

export function clearCatalogCache() {
  catalogs.clear();
}

function loadCatalog(env: Env, origin: string) {
  let pending = catalogs.get(origin);
  if (!pending) {
    pending = env.ASSETS.fetch(new Request(new URL('/catalog.json', origin))).then(async response => {
      if (!response.ok) throw new Error('catalog unavailable');
      return response.json() as Promise<Catalog>;
    }).catch(error => {
      catalogs.delete(origin);
      throw error;
    });
    catalogs.set(origin, pending);
  }
  return pending;
}

function text(body: string, status: number, extra?: HeadersInit) {
  return new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...extra } });
}

async function proxyBundle(request: Request, env: Env, url: URL, sha256: string) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return text('Method not allowed', 405, { allow: 'GET, HEAD' });
  }
  let catalog: Catalog;
  try {
    catalog = await loadCatalog(env, url.origin);
  } catch (error) {
    console.error(JSON.stringify({ message: 'catalog read failed', error: error instanceof Error ? error.message : String(error) }));
    return text('Game catalog is unavailable', 503);
  }
  const game = catalog.games.find(entry => entry.mode === 'bundle' && entry.sha256 === sha256);
  if (!game || !game.bytes || game.bytes > maxBundleBytes) return text('Not found', 404);
  const upstreamUrl = `${bundleOrigin}/${bundlePrefix}${sha256}.zip`;
  const headers = new Headers();
  const range = request.headers.get('range');
  if (range) headers.set('range', range);
  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, { method: request.method, headers, redirect: 'manual' });
  } catch (error) {
    console.error(JSON.stringify({ message: 'bundle proxy failed', sha256, error: error instanceof Error ? error.message : String(error) }));
    return text('Catalog download failed', 502);
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel();
    console.error(JSON.stringify({ message: 'bundle proxy refused redirect', sha256, status: upstream.status }));
    return text('Catalog download was redirected', 502);
  }
  if (!upstream.ok && upstream.status !== 206) {
    await upstream.body?.cancel();
    console.error(JSON.stringify({ message: 'bundle proxy upstream error', sha256, status: upstream.status }));
    return text('Catalog download failed', upstream.status === 404 ? 404 : 502);
  }
  const length = Number(upstream.headers.get('content-length') || 0);
  if (length > maxBundleBytes) {
    await upstream.body?.cancel();
    console.error(JSON.stringify({ message: 'bundle proxy rejected oversized object', sha256, bytes: length }));
    return text('Game bundle is too large', 413);
  }
  const responseHeaders = new Headers();
  responseHeaders.set('content-type', upstream.headers.get('content-type') || 'application/zip');
  responseHeaders.set('cache-control', 'public, max-age=31536000, immutable');
  responseHeaders.set('x-content-type-options', 'nosniff');
  for (const name of ['content-length', 'content-range', 'accept-ranges', 'etag']) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: responseHeaders });
}

async function gameMeta(env: Env, origin: string, id: string, kind: 'play' | 'remix') {
  const fallback = {
    title: kind === 'remix' ? '开发 · OpenGame' : 'Play · OpenGame',
    description: kind === 'remix' ? '从模板复制一份草稿，在浏览器里修改后再分享。' : '在浏览器里玩这个小游戏。',
    url: new URL(kind === 'remix' ? `/remix/${id}` : `/play/${id}`, origin).href,
    image: '',
  };
  try {
    const catalog = await loadCatalog(env, origin);
    const game = catalog.games.find(entry => entry.id === id);
    return game ? gameShareMeta(game, origin, kind) : fallback;
  } catch {
    return fallback;
  }
}

async function documentShell(request: Request, env: Env, url: URL, assetPath: string, unavailable: string, meta: { title: string; description: string; url: string; image: string }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return text('Method not allowed', 405, { allow: 'GET, HEAD' });
  }
  const page = await env.ASSETS.fetch(new Request(new URL(assetPath, url.origin)));
  if (!page.ok) return text(unavailable, 503);
  const html = applyShareMeta(await page.text(), meta);
  return new Response(request.method === 'HEAD' ? null : html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function notFound(request: Request, env: Env, url: URL) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return text('Method not allowed', 405, { allow: 'GET, HEAD' });
  }
  const page = await env.ASSETS.fetch(new Request(new URL('/404.html', url.origin)));
  return new Response(request.method === 'HEAD' ? null : page.body, {
    status: 404,
    headers: { 'content-type': page.headers.get('content-type') || 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/model' || url.pathname === '/api/model/') return handleModelProxy(request);
    const posterImage = await handlePosterRequest(request, env);
    if (posterImage) return posterImage;
    const share = await handleShareRequest(request, env);
    if (share) return share;
    const bundle = bundlePath.exec(url.pathname);
    if (bundle) return proxyBundle(request, env, url, bundle[1]);
    const player = playerPath.exec(url.pathname);
    if (player) return documentShell(request, env, url, '/player.html', 'Player is unavailable', await gameMeta(env, url.origin, player[1], 'play'));
    const remix = remixPath.exec(url.pathname);
    if (remix) return documentShell(request, env, url, '/remix.html', 'Remix studio is unavailable', await gameMeta(env, url.origin, remix[1], 'remix'));
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return documentShell(request, env, url, '/index.html', 'Gallery is unavailable', homeShareMeta(url.origin));
    }
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;
    return notFound(request, env, url);
  },
};
