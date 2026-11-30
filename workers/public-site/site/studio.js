import { unzip } from './unzip.mjs';
import { zipStore } from './zip-store.mjs';
import { buildPreviewDocument, decodeText, isTextPath, previewSandbox } from './preview.mjs';
import {
  addFile, chooseDraft, createDraft, memoryRepository, openDraftRepository, removeFile, safeDraftPath, withFileText,
} from './drafts.mjs';
import { mountAssistant } from './assistant.js';
import { snapshotFromDraft } from './share.mjs';
import { bindShareButton } from './share-ui.js';

const galleryKey = 'opengame.gallery';
const messages = {
  'unsafe-path': '文件名不能包含上级目录或空段。',
  'missing-entry': '这份草稿没有可预览的入口页面。',
  'missing-file': '文件不在这份草稿里。',
  'duplicate-file': '已经有这个文件。',
  'entry-protected': '入口页面要留着，预览才打得开。',
  'preview-too-large': '这份草稿太大，浏览器预览放不下。你仍可以修改文件并下载。',
  'invalid-template': '模板编号不正确。',
  'storage-unavailable': '这台浏览器保存不了草稿。刷新后，没下载的修改会消失。',
};

const tree = document.querySelector('#file-tree');
const editor = document.querySelector('#editor');
const gutter = document.querySelector('#editor-gutter');
const codeRow = document.querySelector('#studio-code');
const binaryNote = document.querySelector('#editor-binary');
const editorLabel = document.querySelector('#editor-label');
const frame = document.querySelector('#preview-frame');
const previewError = document.querySelector('#preview-error');
const status = document.querySelector('#studio-status');
const progress = document.querySelector('#studio-progress');
const titleInput = document.querySelector('#studio-title');
const draftSelect = document.querySelector('#draft-select');
const panes = document.querySelector('#studio-panes');
const missing = document.querySelector('#studio-missing');
const confirm = document.querySelector('#studio-confirm');
const downloadButton = document.querySelector('#studio-download');
const shareButton = document.querySelector('#studio-share');
const refreshButton = document.querySelector('#studio-refresh');
const recopyButton = document.querySelector('#studio-recopy');
const deleteButton = document.querySelector('#delete-file');
const newFileForm = document.querySelector('#new-file');
const backLink = document.querySelector('#studio-back');
const playLink = document.querySelector('#studio-play');

let repo = memoryRepository();
let draft = null;
let template = null;
let current = '';
let timer = 0;
let usingMemory = false;

function explain(error) {
  const code = error?.code || error?.message;
  return messages[code] || (error instanceof Error ? error.message : '出现问题了。');
}

function setStatus(text) {
  status.textContent = text;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}

async function downloadBundle(game, onProgress) {
  const response = await fetch(`/catalog-bundles/${game.sha256}.zip`);
  if (!response.ok) throw new Error('模板压缩包下载失败。');
  const declared = Number(response.headers.get('content-length') || 0);
  if (game.bytes && declared && declared !== game.bytes) throw new Error('下载大小和目录不一致。');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('模板压缩包下载失败。');
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onProgress?.(received, declared || game.bytes || 0);
  }
  if (game.bytes && received !== game.bytes) throw new Error('下载大小和目录不一致。');
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (await sha256Hex(bytes) !== game.sha256) throw new Error('下载内容和公布的目录不一致。');
  return bytes;
}

async function loadTemplateFiles(game, onProgress) {
  if (game.mode === 'static') {
    if (!Array.isArray(game.files) || game.files.length === 0) throw new Error('这个模板没有可复制的文件。');
    const files = [];
    for (const name of game.files) {
      const safe = safeDraftPath(name);
      const response = await fetch(`/games/${encodeURIComponent(game.id)}/${safe.split('/').map(encodeURIComponent).join('/')}`);
      if (!response.ok) throw new Error(`读不到模板文件 ${safe}。`);
      files.push({ name: safe, data: new Uint8Array(await response.arrayBuffer()) });
    }
    return files;
  }
  const packed = await downloadBundle(game, onProgress);
  const unpacked = await unzip(packed);
  const entry = game.entry || 'index.html';
  if (!unpacked.some(file => file.name === entry)) throw new Error('这个模板里没有可预览的页面。');
  return unpacked.map(file => ({ name: file.name, data: file.data }));
}

function templateLabel(game) {
  return game.i18n?.['zh-CN']?.title || game.title || game.id;
}

function renderGutter() {
  const count = Math.max(1, editor.value.split('\n').length);
  if (gutter.dataset.lines === String(count)) return;
  gutter.dataset.lines = String(count);
  const numbers = [];
  for (let line = 1; line <= count; line += 1) numbers.push(String(line));
  gutter.textContent = numbers.join('\n');
}

function renderTree() {
  const root = { dirs: new Map(), files: [] };
  for (const file of [...draft.files].sort((left, right) => left.name.localeCompare(right.name))) {
    const parts = file.name.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
    node.files.push(file);
  }
  const list = document.createElement('div');
  list.className = 'studio-tree';
  appendNode(list, root, 0);
  tree.replaceChildren(list);
}

function appendNode(parent, node, depth) {
  for (const [name, child] of node.dirs) {
    const label = document.createElement('div');
    label.className = 'studio-folder';
    label.style.setProperty('--depth', String(depth));
    label.textContent = name;
    parent.append(label);
    appendNode(parent, child, depth + 1);
  }
  for (const file of node.files) {
    const button = document.createElement('button');
    button.type = 'button';
    button.style.setProperty('--depth', String(depth));
    button.textContent = file.name.split('/').at(-1);
    button.title = file.name;
    if (file.name === current) button.setAttribute('aria-current', 'true');
    button.addEventListener('click', () => selectFile(file.name));
    parent.append(button);
  }
}

function selectFile(name) {
  current = name;
  const file = draft.files.find(entry => entry.name === name);
  const text = file && isTextPath(name);
  editorLabel.textContent = name;
  codeRow.hidden = !text;
  binaryNote.hidden = text;
  deleteButton.hidden = !file || name === draft.entry;
  confirm.hidden = true;
  if (text) {
    editor.value = decodeText(file.data);
    renderGutter();
    gutter.scrollTop = 0;
  }
  renderTree();
}

function renderPreview() {
  if (frame.getAttribute('sandbox') !== previewSandbox) frame.setAttribute('sandbox', previewSandbox);
  try {
    frame.removeAttribute('src');
    frame.srcdoc = buildPreviewDocument(draft.files, draft.entry);
    previewError.hidden = true;
    return true;
  } catch (error) {
    previewError.hidden = false;
    previewError.textContent = explain(error);
    setStatus(explain(error));
    return false;
  }
}

let persistQueue = Promise.resolve();
function persist() {
  const snapshot = draft;
  persistQueue = persistQueue.catch(() => {}).then(() => repo.put(snapshot)).then(() => {
    if (usingMemory && snapshot === draft) setStatus('已写在这次打开的页面里。这台浏览器保存不了草稿。');
  }).catch(error => {
    if (snapshot === draft) setStatus(explain(error));
  });
  return persistQueue;
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = 0;
    void persist();
    if (renderPreview()) setStatus('已保存，预览已更新。');
  }, 400);
}

function commitDraft() {
  if (!draft) return;
  if (timer) {
    clearTimeout(timer);
    timer = 0;
  }
  void persist();
}

function flush() {
  commitDraft();
  if (draft && renderPreview()) setStatus('已保存，预览已更新。');
}

function applyAssistantDraft(next, path) {
  draft = next;
  const file = current && draft.files.find(entry => entry.name === current);
  if (file && isTextPath(current)) {
    const text = decodeText(file.data);
    if (editor.value !== text) {
      editor.value = text;
      renderGutter();
    }
    codeRow.hidden = false;
    binaryNote.hidden = true;
  }
  renderTree();
  void persist();
  if (renderPreview()) setStatus(path ? `已写入 ${path}，预览已更新。` : '助手已改完，预览已更新。');
}

function setAssistantBusy(busy) {
  editor.readOnly = busy;
  titleInput.readOnly = busy;
  newFileForm.querySelector('button').disabled = busy;
  newFileForm.elements.name.disabled = busy;
  deleteButton.disabled = busy || !current || current === draft?.entry;
  downloadButton.disabled = busy || !draft;
  shareButton.disabled = busy || !draft;
  refreshButton.disabled = busy || !draft;
  recopyButton.disabled = busy;
  if (busy) draftSelect.disabled = true;
  else if (template) void refreshDraftList();
}

async function refreshDraftList() {
  const items = await repo.list(template.id);
  draftSelect.replaceChildren();
  for (const item of items) {
    const option = document.createElement('option');
    option.value = item.id;
    option.textContent = item.title || item.id;
    draftSelect.append(option);
  }
  draftSelect.value = draft.id;
  draftSelect.disabled = items.length === 0;
}

function showDraft(next) {
  draft = next;
  titleInput.disabled = false;
  titleInput.value = draft.title;
  downloadButton.disabled = false;
  shareButton.disabled = false;
  refreshButton.disabled = false;
  panes.hidden = false;
  missing.hidden = true;
  document.title = `${draft.title} · 开发 · OpenGame`;
  const url = new URL(location.href);
  if (url.searchParams.get('draft') !== draft.id) {
    url.searchParams.set('draft', draft.id);
    history.replaceState(null, '', `${url.pathname}${url.search}`);
  }
  selectFile(draft.files.some(file => file.name === draft.entry) ? draft.entry : draft.files[0].name);
  if (renderPreview()) setStatus(usingMemory ? messages['storage-unavailable'] : '草稿已保存在这台浏览器。');
  return refreshDraftList();
}

async function copyTemplate(game) {
  progress.hidden = game.mode === 'static';
  setStatus(game.mode === 'static' ? '正在复制模板…' : '正在下载模板…');
  const files = await loadTemplateFiles(game, (received, total) => {
    progress.hidden = false;
    progress.max = total || received || 1;
    progress.value = received;
  });
  progress.hidden = true;
  const created = createDraft({
    templateId: game.id,
    title: `${templateLabel(game)}的草稿`,
    entry: game.entry || 'index.html',
    files,
  });
  await repo.put(created);
  return created;
}

function ask(text, label, action) {
  confirm.hidden = false;
  confirm.replaceChildren();
  confirm.append(document.createTextNode(text));
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'ui-button ui-button--ghost';
  go.textContent = label;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'ui-button ui-button--ghost';
  cancel.textContent = '取消';
  cancel.addEventListener('click', () => { confirm.hidden = true; });
  go.addEventListener('click', () => {
    confirm.hidden = true;
    action();
  });
  confirm.append(go, cancel);
}

async function start() {
  try {
    const saved = sessionStorage.getItem(galleryKey);
    if (saved) backLink.href = `/${saved}`;
  } catch { /* private mode */ }

  const match = /^\/remix\/([A-Za-z0-9][A-Za-z0-9_-]{0,100})\/?$/.exec(location.pathname);
  if (!match) {
    missing.hidden = false;
    missing.textContent = '从游戏列表里选一个模板再开始开发。';
    return;
  }
  const templateId = match[1];
  playLink.href = `/play/${encodeURIComponent(templateId)}`;
  for (const tab of document.querySelectorAll('[data-pane]')) {
    tab.addEventListener('click', () => {
      for (const item of document.querySelectorAll('[data-pane]')) {
        const selected = item === tab;
        if (selected) item.setAttribute('aria-selected', 'true');
        else item.removeAttribute('aria-selected');
      }
      for (const panel of document.querySelectorAll('[data-pane-panel]')) {
        panel.classList.toggle('is-active', panel.dataset.panePanel === tab.dataset.pane);
      }
    });
  }

  try {
    repo = await openDraftRepository();
  } catch {
    usingMemory = true;
    repo = memoryRepository();
    setStatus(messages['storage-unavailable']);
  }

  const response = await fetch('/catalog.json');
  if (!response.ok) throw new Error('游戏目录没有加载。');
  const catalog = await response.json();
  template = catalog.games.find(game => game.id === templateId);
  if (!template) {
    missing.hidden = false;
    missing.textContent = '目录里没有这个模板。';
    return;
  }
  const requested = new URLSearchParams(location.search).get('draft') || '';
  const choice = chooseDraft(await repo.list(templateId), templateId, requested);
  if (choice.action === 'missing') {
    missing.hidden = false;
    missing.textContent = '找不到这份草稿。可以再从模板复制一份。';
    return;
  }
  const next = choice.action === 'open' ? choice.draft : await copyTemplate(template);
  await showDraft(next);
}

editor.addEventListener('input', () => {
  if (!draft || !current || !isTextPath(current)) return;
  draft = withFileText(draft, current, editor.value);
  renderGutter();
  schedule();
});
editor.addEventListener('scroll', () => { gutter.scrollTop = editor.scrollTop; });
editor.addEventListener('keydown', event => {
  if (event.key === 'Tab') {
    event.preventDefault();
    editor.setRangeText('  ', editor.selectionStart, editor.selectionEnd, 'end');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    flush();
  }
});
titleInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    titleInput.blur();
  }
  if (event.key === 'Escape') {
    titleInput.value = draft?.title || '';
    titleInput.blur();
  }
});
titleInput.addEventListener('change', () => {
  if (!draft) return;
  const title = titleInput.value.trim().slice(0, 120) || draft.templateId;
  titleInput.value = title;
  draft = { ...draft, title, updatedAt: Date.now() };
  document.title = `${title} · 开发 · OpenGame`;
  void persist().then(() => refreshDraftList());
});
draftSelect.addEventListener('change', () => {
  if (!template || draftSelect.value === draft?.id) return;
  flush();
  const url = new URL(location.href);
  url.searchParams.set('draft', draftSelect.value);
  location.assign(`${url.pathname}${url.search}`);
});
downloadButton.addEventListener('click', () => {
  if (!draft) return;
  flush();
  const bytes = zipStore(draft.files);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${draft.templateId}-remix.zip`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  setStatus('压缩包已开始下载。');
});
refreshButton.addEventListener('click', () => { if (draft) flush(); });
recopyButton.addEventListener('click', () => {
  if (!template) {
    location.href = '/';
    return;
  }
  ask('会从模板再复制一份。现在的草稿还留着。', '开始复制', () => {
    copyTemplate(template).then(next => {
      location.assign(`/remix/${encodeURIComponent(template.id)}?draft=${encodeURIComponent(next.id)}`);
    }).catch(error => setStatus(explain(error)));
  });
});
deleteButton.addEventListener('click', () => {
  if (!current || current === draft?.entry) return;
  ask(`删除 ${current}？`, '删除', () => {
    try {
      draft = removeFile(draft, current);
      selectFile(draft.entry);
      schedule();
    } catch (error) {
      setStatus(explain(error));
    }
  });
});
newFileForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!draft) return;
  const name = newFileForm.elements.name.value.trim();
  try {
    draft = addFile(draft, name, '');
    newFileForm.elements.name.value = '';
    selectFile(draft.files.at(-1).name);
    schedule();
    editor.focus();
  } catch (error) {
    setStatus(explain(error));
  }
});
addEventListener('pagehide', () => {
  if (timer) {
    clearTimeout(timer);
    timer = 0;
    void persist();
  }
});

async function publishCurrentDraft() {
  commitDraft();
  const title = (titleInput.value || draft.title || '').trim().slice(0, 80) || draft.templateId;
  const description = (template?.i18n?.['zh-CN']?.description || template?.description || '').slice(0, 160);
  const payload = snapshotFromDraft({ ...draft, title }, { description });
  const response = await fetch('/api/shares', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let result = {};
  try { result = await response.json(); } catch { result = {}; }
  if (!response.ok) {
    const error = new Error(result.error || 'store-failed');
    error.code = result.error || 'store-failed';
    throw error;
  }
  return result;
}

bindShareButton(shareButton, () => {
  if (!draft || !template) return null;
  const label = templateLabel(template);
  return {
    title: label,
    text: template.i18n?.['zh-CN']?.description || template.description || '',
    url: new URL(`/play/${encodeURIComponent(template.id)}`, location.origin).href,
    image: template.cover ? new URL(template.cover, location.origin).href : '',
    note: '上面的链接是模板的公开试玩页。',
    publishLabel: '发布当前草稿',
    publishHint: '草稿还在这台浏览器里。发布后会得到一个公开链接，拿到链接的人都能玩。模型密钥和模型配置不会上传。',
    publish: publishCurrentDraft,
  };
});

mountAssistant({
  getDraft: () => draft,
  commitDraft,
  applyDraft: applyAssistantDraft,
  setBusy: setAssistantBusy,
});

start().catch(error => {
  progress.hidden = true;
  missing.hidden = false;
  missing.textContent = explain(error);
  setStatus(explain(error));
});
