/** Browser drafts are copies. Editing one never writes back to the shared template. */

const templateIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/;
const draftIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

function fail(code) {
  return Object.assign(new Error(code), { code });
}

export function safeDraftPath(name) {
  if (typeof name !== 'string' || !name || name.length > 240 || /[\0\\<>"'`]/.test(name) || name.startsWith('/')) {
    throw fail('unsafe-path');
  }
  const parts = name.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) throw fail('unsafe-path');
  return parts.join('/');
}

function copyBytes(data) {
  if (data instanceof Uint8Array) return new Uint8Array(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw fail('unsafe-path');
}

export function cloneDraft(draft) {
  return {
    id: draft.id,
    templateId: draft.templateId,
    title: draft.title,
    entry: draft.entry,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    files: draft.files.map(file => ({ name: file.name, data: copyBytes(file.data) })),
  };
}

export function createDraft({ id = crypto.randomUUID(), templateId, title, entry, files, now = Date.now() }) {
  if (!templateIdPattern.test(templateId || '')) throw fail('invalid-template');
  if (!draftIdPattern.test(id)) throw fail('invalid-template');
  const safeEntry = safeDraftPath(entry || 'index.html');
  const copied = (files || []).map(file => ({ name: safeDraftPath(file.name), data: copyBytes(file.data) }));
  if (!copied.some(file => file.name === safeEntry)) throw fail('missing-entry');
  return {
    id,
    templateId,
    title: String(title || templateId).slice(0, 120),
    entry: safeEntry,
    createdAt: now,
    updatedAt: now,
    files: copied,
  };
}

/** Returns a new draft. Unchanged file objects keep their byte arrays so callers can cache them. */
export function withFileText(draft, name, text, now = Date.now()) {
  const safe = safeDraftPath(name);
  let found = false;
  const files = draft.files.map(file => {
    if (file.name !== safe) return file;
    found = true;
    return { name: file.name, data: new TextEncoder().encode(String(text)) };
  });
  if (!found) throw fail('missing-file');
  return { ...draft, files, updatedAt: now };
}

export function addFile(draft, name, text = '', now = Date.now()) {
  const safe = safeDraftPath(name);
  if (draft.files.some(file => file.name === safe)) throw fail('duplicate-file');
  return {
    ...draft,
    updatedAt: now,
    files: [...draft.files, { name: safe, data: new TextEncoder().encode(String(text)) }],
  };
}

export function removeFile(draft, name, now = Date.now()) {
  const safe = safeDraftPath(name);
  if (safe === draft.entry) throw fail('entry-protected');
  if (!draft.files.some(file => file.name === safe)) throw fail('missing-file');
  return { ...draft, updatedAt: now, files: draft.files.filter(file => file.name !== safe) };
}

export function chooseDraft(drafts, templateId, requestedId = '') {
  const mine = drafts.filter(draft => draft.templateId === templateId);
  if (requestedId) {
    const found = mine.find(draft => draft.id === requestedId);
    return found ? { action: 'open', draft: found } : { action: 'missing' };
  }
  const latest = [...mine].sort((left, right) => right.updatedAt - left.updatedAt)[0];
  return latest ? { action: 'open', draft: latest } : { action: 'create' };
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function memoryRepository(initial = []) {
  const drafts = new Map(initial.map(draft => [draft.id, cloneDraft(draft)]));
  return {
    async put(draft) { drafts.set(draft.id, cloneDraft(draft)); },
    async get(id) {
      const draft = drafts.get(id);
      return draft ? cloneDraft(draft) : null;
    },
    async list(templateId) {
      return [...drafts.values()]
        .filter(draft => draft.templateId === templateId)
        .map(draft => cloneDraft(draft))
        .sort((left, right) => right.updatedAt - left.updatedAt);
    },
    async remove(id) { drafts.delete(id); },
  };
}

export function repositoryFromDatabase(db) {
  const store = mode => db.transaction('drafts', mode).objectStore('drafts');
  return {
    put(draft) { return requestToPromise(store('readwrite').put(cloneDraft(draft))); },
    async get(id) {
      const row = await requestToPromise(store('readonly').get(id));
      return row ? cloneDraft(row) : null;
    },
    async list(templateId) {
      const rows = await requestToPromise(store('readonly').index('templateId').getAll(templateId));
      return rows.map(row => cloneDraft(row)).sort((left, right) => right.updatedAt - left.updatedAt);
    },
    remove(id) { return requestToPromise(store('readwrite').delete(id)); },
  };
}

export function openDraftRepository(indexedDBImpl = globalThis.indexedDB) {
  if (!indexedDBImpl) return Promise.reject(Object.assign(new Error('storage-unavailable'), { code: 'storage-unavailable' }));
  return new Promise((resolve, reject) => {
    const request = indexedDBImpl.open('opengame-remix', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('drafts')) {
        const drafts = db.createObjectStore('drafts', { keyPath: 'id' });
        drafts.createIndex('templateId', 'templateId', { unique: false });
      }
    };
    request.onerror = () => reject(request.error || fail('storage-unavailable'));
    request.onsuccess = () => resolve(repositoryFromDatabase(request.result));
  });
}
