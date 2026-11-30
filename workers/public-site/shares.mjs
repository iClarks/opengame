/**
 * Publish a remix snapshot and serve it at /s/<id>.
 * KV holds the small manifest. R2 holds the files. Neither stores model keys.
 * File responses are not an open proxy: only paths named in that manifest are read.
 */

import { safeDraftPath } from './drafts.mjs';
import { mimeFor } from './preview.mjs';
import {
  applyShareMeta, clipText, maxShareRequestBytes, newShareId, parseSharePayload, shareIdPattern,
} from './share.mjs';

export const maxPublishesPerHour = 30;

const storageMessage = 'Create the SHARES KV namespace and the SHARE_BUCKET R2 bucket, then set their bindings in workers/public-site/wrangler.jsonc before deploying.';

const errorStatus = {
  'storage-unconfigured': 503,
  'secret-rejected': 400,
  'too-large': 413,
  'invalid-snapshot': 400,
  'rate-limited': 429,
  'cross-origin': 403,
  'not-found': 404,
  'store-failed': 500,
  method: 405,
};

function fail(code) {
  return Object.assign(new Error(code), { code });
}

export function shareStorageReady(env) {
  return Boolean(env?.SHARES && typeof env.SHARES.get === 'function' && typeof env.SHARES.put === 'function'
    && env?.SHARE_BUCKET && typeof env.SHARE_BUCKET.get === 'function' && typeof env.SHARE_BUCKET.put === 'function');
}

export function matchShareRoute(pathname) {
  if (pathname === '/api/shares' || pathname === '/api/shares/') return { kind: 'publish' };
  let match = /^\/api\/shares\/([A-Za-z0-9_-]{22})\/?$/.exec(pathname);
  if (match && shareIdPattern.test(match[1])) return { kind: 'meta', id: match[1] };
  match = /^\/s\/([A-Za-z0-9_-]{22})\/cover\/?$/.exec(pathname);
  if (match && shareIdPattern.test(match[1])) return { kind: 'cover', id: match[1] };
  match = /^\/s\/([A-Za-z0-9_-]{22})\/files\/(.+)$/.exec(pathname);
  if (match && shareIdPattern.test(match[1])) return { kind: 'file', id: match[1], file: match[2] };
  match = /^\/s\/([A-Za-z0-9_-]{22})\/?$/.exec(pathname);
  if (match && shareIdPattern.test(match[1])) return { kind: 'page', id: match[1] };
  return null;
}

function json(body, status, extra) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extra,
    },
  });
}

function shareError(code) {
  const status = errorStatus[code] || 400;
  const body = { error: code };
  if (code === 'storage-unconfigured') body.message = storageMessage;
  return json(body, status, code === 'method' ? { allow: 'POST' } : undefined);
}

function text(body, status) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

function sameOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      if (new URL(origin).origin !== url.origin) return false;
    } catch {
      return false;
    }
  }
  const site = request.headers.get('sec-fetch-site');
  return !site || site === 'same-origin' || site === 'none';
}

function clientKey(request) {
  const raw = request.headers.get('cf-connecting-ip') || 'unknown';
  return raw.replace(/[^A-Za-z0-9:._-]/g, '').slice(0, 64) || 'unknown';
}

async function readLimited(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxShareRequestBytes) throw fail('too-large');
  if (!request.body) throw fail('invalid-snapshot');
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxShareRequestBytes) {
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

async function enforceRate(env, request) {
  const bucket = Math.floor(Date.now() / 3_600_000);
  const key = `rate:${clientKey(request)}:${bucket}`;
  const current = Number(await env.SHARES.get(key) || '0');
  if (!Number.isFinite(current) || current >= maxPublishesPerHour) throw fail('rate-limited');
  await env.SHARES.put(key, String(current + 1), { expirationTtl: 7_200 });
}

function objectKey(id, path) {
  return `shares/${id}/${path}`;
}

async function readManifest(env, id) {
  const raw = await env.SHARES.get(`share:${id}`);
  if (!raw) return null;
  try {
    const manifest = JSON.parse(raw);
    if (!manifest || manifest.id !== id || !Array.isArray(manifest.files)) return null;
    return manifest;
  } catch {
    return null;
  }
}

function contentType(path) {
  const type = mimeFor(path);
  if (type.startsWith('text/') || type === 'image/svg+xml' || type === 'application/javascript' || type === 'text/javascript') {
    return `${type}; charset=utf-8`;
  }
  return type;
}

function filePolicy(path) {
  const extension = path.split('.').pop()?.toLowerCase() || '';
  if (extension === 'html' || extension === 'htm' || extension === 'svg') return "default-src 'none'; sandbox";
  return "default-src 'none'";
}

async function readObject(env, id, path) {
  const object = await env.SHARE_BUCKET.get(objectKey(id, path));
  if (!object) return null;
  return new Uint8Array(await object.arrayBuffer());
}

function fileResponse(bytes, path, method) {
  const base = path.split('/').pop().replace(/["\r\n]/g, '');
  return new Response(method === 'HEAD' ? null : bytes, {
    status: 200,
    headers: {
      'content-type': contentType(path),
      'content-length': String(bytes.byteLength),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': filePolicy(path),
      'content-disposition': `inline; filename="${base}"`,
      'x-robots-tag': 'noindex',
    },
  });
}

function shareMeta(manifest, origin) {
  const description = clipText(`${manifest.description || '在浏览器里玩这个小游戏。'} 拿到链接的人都能玩。`, 180);
  return {
    title: `${manifest.title} · OpenGame`,
    description,
    url: new URL(`/s/${manifest.id}`, origin).href,
    image: manifest.cover ? new URL(`/s/${manifest.id}/cover`, origin).href : '',
  };
}

function storagePage() {
  return new Response(
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>还不能公开分享</title></head><body><p>公开分享的存储还没接上，作品暂时发不出去，也打不开。</p><p>${storageMessage}</p></body></html>`,
    { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );
}

async function publish(request, env, url) {
  if (request.method !== 'POST') return shareError('method');
  if (!sameOrigin(request, url)) return shareError('cross-origin');
  if (!shareStorageReady(env)) return shareError('storage-unconfigured');
  const type = request.headers.get('content-type') || '';
  if (!type.toLowerCase().includes('application/json')) return shareError('invalid-snapshot');
  try {
    const declared = Number(request.headers.get('content-length') || 0);
    if (Number.isFinite(declared) && declared > maxShareRequestBytes) throw fail('too-large');
    await enforceRate(env, request);
    const snapshot = parseSharePayload(JSON.parse(await readLimited(request)));
    const id = newShareId();
    for (const file of snapshot.files) {
      await env.SHARE_BUCKET.put(objectKey(id, file.path), file.bytes, {
        httpMetadata: { contentType: mimeFor(file.path) },
      });
    }
    const manifest = {
      id,
      title: snapshot.title,
      description: snapshot.description,
      templateId: snapshot.templateId,
      entry: snapshot.entry,
      cover: snapshot.cover,
      createdAt: new Date().toISOString(),
      files: snapshot.files.map(file => ({ path: file.path, bytes: file.bytes.byteLength })),
    };
    await env.SHARES.put(`share:${id}`, JSON.stringify(manifest));
    const meta = shareMeta(manifest, url.origin);
    return json({ id, url: meta.url, title: manifest.title, description: meta.description, image: meta.image }, 201);
  } catch (error) {
    const code = error instanceof SyntaxError ? 'invalid-snapshot' : error?.code;
    if (code && errorStatus[code]) return shareError(code);
    console.error(JSON.stringify({ message: 'share publish failed' }));
    return shareError('store-failed');
  }
}

async function serveFile(request, env, id, path) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return text('Method not allowed', 405);
  if (!shareStorageReady(env)) return shareError('storage-unconfigured');
  let safe = '';
  try {
    safe = safeDraftPath(path.split('/').map(part => decodeURIComponent(part)).join('/'));
  } catch {
    return text('Not found', 404);
  }
  const manifest = await readManifest(env, id);
  if (!manifest || !manifest.files.some(file => file.path === safe)) return text('Not found', 404);
  const bytes = await readObject(env, id, safe);
  if (!bytes) return text('Not found', 404);
  return fileResponse(bytes, safe, request.method);
}

export async function handleShareRequest(request, env) {
  const url = new URL(request.url);
  const route = matchShareRoute(url.pathname);
  if (!route) return null;
  if (route.kind === 'publish') return publish(request, env, url);
  if (route.kind === 'file') return serveFile(request, env, route.id, route.file);
  if (request.method !== 'GET' && request.method !== 'HEAD') return text('Method not allowed', 405);
  if (!shareStorageReady(env)) return route.kind === 'page' ? storagePage() : shareError('storage-unconfigured');
  const manifest = await readManifest(env, route.id);
  if (!manifest) {
    if (route.kind === 'page') return null;
    return route.kind === 'meta' ? shareError('not-found') : text('Not found', 404);
  }
  if (route.kind === 'meta') {
    const meta = shareMeta(manifest, url.origin);
    return json({
      id: manifest.id,
      title: manifest.title,
      description: meta.description,
      templateId: manifest.templateId,
      entry: manifest.entry,
      url: meta.url,
      image: meta.image,
      files: manifest.files,
    }, 200);
  }
  if (route.kind === 'cover') {
    if (!manifest.cover) return text('Not found', 404);
    const bytes = await readObject(env, route.id, manifest.cover);
    if (!bytes) return text('Not found', 404);
    return fileResponse(bytes, manifest.cover, request.method);
  }
  const page = await env.ASSETS.fetch(new Request(new URL('/share.html', url.origin)));
  if (!page.ok) return text('Shared game is unavailable', 503);
  const html = applyShareMeta(await page.text(), shareMeta(manifest, url.origin));
  return new Response(request.method === 'HEAD' ? null : html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}
