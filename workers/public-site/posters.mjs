/**
 * Stores one generated share poster so the phone can long-press a real image URL.
 * The object is the picture only. It does not carry model keys or a file proxy.
 */

import { newShareId, shareIdPattern } from './share.mjs';
import { maxPublishesPerHour, shareStorageReady } from './shares.mjs';

export const maxPosterBytes = 3 * 1024 * 1024;

const storageMessage = 'Create the SHARES KV namespace and the SHARE_BUCKET R2 bucket, then set their bindings in workers/public-site/wrangler.jsonc before deploying.';

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function fail(code) {
  return Object.assign(new Error(code), { code });
}

export function isPng(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < pngSignature.length) return false;
  return pngSignature.every((byte, index) => bytes[index] === byte);
}

export function matchPosterRoute(pathname) {
  if (pathname === '/api/posters' || pathname === '/api/posters/') return { kind: 'publish' };
  const match = /^\/posters\/([A-Za-z0-9_-]{22})\.png$/.exec(pathname);
  if (match && shareIdPattern.test(match[1])) return { kind: 'image', id: match[1] };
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

function posterError(code) {
  const status = {
    'storage-unconfigured': 503,
    'invalid-poster': 400,
    'too-large': 413,
    'rate-limited': 429,
    'cross-origin': 403,
    'not-found': 404,
    'store-failed': 500,
    method: 405,
  }[code] || 400;
  const body = { error: code };
  if (code === 'storage-unconfigured') body.message = storageMessage;
  return json(body, status, code === 'method' ? { allow: 'POST' } : undefined);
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

async function readPng(request) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxPosterBytes) throw fail('too-large');
  if (!request.body) throw fail('invalid-poster');
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxPosterBytes) {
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
  if (!isPng(bytes)) throw fail('invalid-poster');
  return bytes;
}

async function enforceRate(env, request) {
  const bucket = Math.floor(Date.now() / 3_600_000);
  const key = `poster-rate:${clientKey(request)}:${bucket}`;
  const current = Number(await env.SHARES.get(key) || '0');
  if (!Number.isFinite(current) || current >= maxPublishesPerHour) throw fail('rate-limited');
  await env.SHARES.put(key, String(current + 1), { expirationTtl: 7_200 });
}

function objectKey(id) {
  return `posters/${id}.png`;
}

async function publish(request, env, url) {
  if (request.method !== 'POST') return posterError('method');
  if (!sameOrigin(request, url)) return posterError('cross-origin');
  if (!shareStorageReady(env)) return posterError('storage-unconfigured');
  const type = request.headers.get('content-type') || '';
  if (!type.toLowerCase().includes('image/png')) return posterError('invalid-poster');
  try {
    const declared = Number(request.headers.get('content-length') || 0);
    if (Number.isFinite(declared) && declared > maxPosterBytes) throw fail('too-large');
    await enforceRate(env, request);
    const bytes = await readPng(request);
    const id = newShareId();
    await env.SHARE_BUCKET.put(objectKey(id), bytes, { httpMetadata: { contentType: 'image/png' } });
    await env.SHARES.put(`poster:${id}`, JSON.stringify({ id, bytes: bytes.byteLength, createdAt: new Date().toISOString() }));
    return json({ id, url: new URL(`/posters/${id}.png`, url.origin).href }, 201);
  } catch (error) {
    const known = ['invalid-poster', 'too-large', 'rate-limited', 'cross-origin', 'storage-unconfigured'];
    if (known.includes(error?.code)) return posterError(error.code);
    console.error(JSON.stringify({ message: 'poster publish failed' }));
    return posterError('store-failed');
  }
}

async function serve(request, env, id) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' } });
  }
  if (!shareStorageReady(env)) return posterError('storage-unconfigured');
  const raw = await env.SHARES.get(`poster:${id}`);
  if (!raw) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const object = await env.SHARE_BUCKET.get(objectKey(id));
  if (!object) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const bytes = new Uint8Array(await object.arrayBuffer());
  return new Response(request.method === 'HEAD' ? null : bytes, {
    status: 200,
    headers: {
      'content-type': 'image/png',
      'content-length': String(bytes.byteLength),
      'content-disposition': 'inline; filename="opengame-poster.png"',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
}

export async function handlePosterRequest(request, env) {
  const url = new URL(request.url);
  const route = matchPosterRoute(url.pathname);
  if (!route) return null;
  if (route.kind === 'publish') return publish(request, env, url);
  return serve(request, env, route.id);
}
