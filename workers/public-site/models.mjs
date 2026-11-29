/** Model profiles stay in this browser. The summary used by the page never includes the key. */

import { normalizeBaseUrl, providers, validModelId } from './model-proxy.mjs';

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

function fail(code) {
  return Object.assign(new Error(code), { code });
}

export function maskKey(apiKey) {
  const value = String(apiKey || '');
  if (value.length < 4) return '••••';
  return `••••${value.slice(-4)}`;
}

export function profileSummary(profile) {
  return {
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    model: profile.model,
    baseUrl: profile.baseUrl || '',
    keyMask: maskKey(profile.apiKey),
  };
}

export function normalizeProfile(input, now = Date.now()) {
  const provider = input?.provider;
  if (!providers[provider]) throw fail('unknown-provider');
  const name = String(input?.name || '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 40) throw fail('invalid-name');
  const model = String(input?.model || providers[provider].defaultModel || '').trim();
  if (!validModelId(model)) throw fail('invalid-model');
  const baseUrl = provider === 'custom' ? normalizeBaseUrl(input?.baseUrl) : '';
  const apiKey = String(input?.apiKey || '');
  if (apiKey.length < 8 || apiKey.length > 512 || /[\r\n\0]/.test(apiKey)) throw fail('missing-key');
  const id = input?.id || crypto.randomUUID();
  if (!idPattern.test(id)) throw fail('invalid-name');
  return {
    id,
    name,
    provider,
    model,
    baseUrl,
    apiKey,
    createdAt: Number.isFinite(input?.createdAt) ? input.createdAt : now,
    updatedAt: now,
  };
}

function copyProfile(profile) {
  return {
    id: profile.id,
    name: profile.name,
    provider: profile.provider,
    model: profile.model,
    baseUrl: profile.baseUrl || '',
    apiKey: profile.apiKey,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

export function memoryModelRepository(initial = [], activeId = '') {
  const profiles = new Map(initial.map(profile => [profile.id, copyProfile(profile)]));
  let active = activeId;
  return {
    async list() {
      return [...profiles.values()].map(copyProfile).sort((left, right) => right.updatedAt - left.updatedAt);
    },
    async get(id) {
      const profile = profiles.get(id);
      return profile ? copyProfile(profile) : null;
    },
    async put(profile) {
      profiles.set(profile.id, copyProfile(profile));
    },
    async remove(id) {
      profiles.delete(id);
      if (active === id) active = '';
    },
    async getActive() {
      return active && profiles.has(active) ? active : '';
    },
    async setActive(id) {
      active = profiles.has(id) ? id : '';
      return active;
    },
  };
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function repositoryFromModelDatabase(db) {
  const profiles = mode => db.transaction(['profiles', 'settings'], mode);
  return {
    async list() {
      const rows = await requestToPromise(profiles('readonly').objectStore('profiles').getAll());
      return rows.map(copyProfile).sort((left, right) => right.updatedAt - left.updatedAt);
    },
    async get(id) {
      const row = await requestToPromise(profiles('readonly').objectStore('profiles').get(id));
      return row ? copyProfile(row) : null;
    },
    put(profile) {
      return requestToPromise(profiles('readwrite').objectStore('profiles').put(copyProfile(profile)));
    },
    async remove(id) {
      const current = await requestToPromise(profiles('readonly').objectStore('settings').get('active'));
      await requestToPromise(profiles('readwrite').objectStore('profiles').delete(id));
      if (current?.profileId === id) {
        await requestToPromise(profiles('readwrite').objectStore('settings').put({ id: 'active', profileId: '' }));
      }
    },
    async getActive() {
      const row = await requestToPromise(profiles('readonly').objectStore('settings').get('active'));
      return row?.profileId || '';
    },
    setActive(id) {
      return requestToPromise(profiles('readwrite').objectStore('settings').put({ id: 'active', profileId: id || '' }));
    },
  };
}

export function openModelRepository(indexedDBImpl = globalThis.indexedDB) {
  if (!indexedDBImpl) return Promise.reject(Object.assign(new Error('storage-unavailable'), { code: 'storage-unavailable' }));
  return new Promise((resolve, reject) => {
    const request = indexedDBImpl.open('opengame-models', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('profiles')) db.createObjectStore('profiles', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'id' });
    };
    request.onerror = () => reject(request.error || fail('storage-unavailable'));
    request.onsuccess = () => resolve(repositoryFromModelDatabase(request.result));
  });
}
