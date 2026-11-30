import { buildPreviewDocument, previewSandbox } from './preview.mjs';
import { bindShareButton } from './share-ui.js';

const title = document.querySelector('#share-title');
const status = document.querySelector('#share-status');
const missing = document.querySelector('#share-missing');
const frame = document.querySelector('#share-frame');
const button = document.querySelector('#share-button');
const match = /^\/s\/([A-Za-z0-9_-]{22})\/?$/.exec(location.pathname);

let shareTarget = null;
bindShareButton(button, () => shareTarget);

function fail(message) {
  status.textContent = '';
  frame.hidden = true;
  missing.hidden = false;
  missing.textContent = message;
}

async function loadFile(id, path) {
  const response = await fetch(`/s/${id}/files/${path.split('/').map(encodeURIComponent).join('/')}`);
  if (!response.ok) throw new Error('missing-file');
  return { name: path, data: new Uint8Array(await response.arrayBuffer()) };
}

async function openShare() {
  if (!match) {
    fail('这个地址不是一份公开作品。');
    return;
  }
  const id = match[1];
  const response = await fetch(`/api/shares/${id}`);
  if (response.status === 404) {
    fail('找不到这份作品。链接可能写错了。');
    return;
  }
  if (!response.ok) {
    fail('这份作品暂时打不开。');
    return;
  }
  const manifest = await response.json();
  title.textContent = manifest.title || '作品';
  document.title = `${title.textContent} · OpenGame`;
  shareTarget = {
    title: manifest.title,
    text: manifest.description || '',
    url: manifest.url || location.href,
    image: manifest.image || '',
    note: '拿到这个链接的人都可以玩。',
  };
  button.hidden = false;
  const files = [];
  for (const file of manifest.files || []) files.push(await loadFile(id, file.path));
  if (frame.getAttribute('sandbox') !== previewSandbox) frame.setAttribute('sandbox', previewSandbox);
  frame.srcdoc = buildPreviewDocument(files, manifest.entry || 'index.html');
  frame.hidden = false;
  status.textContent = '';
}

openShare().catch(() => fail('这份作品没有打开。'));
