import { bindShareButton, openShareSheet } from './share-ui.js';
import { unzip } from './unzip.mjs';

const galleryKey = 'opengame.gallery';
const cacheName = 'opengame-bundles-v1';
const mimeTypes = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', ico: 'image/x-icon',
  wasm: 'application/wasm', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'video/mp4',
  webm: 'video/webm', glb: 'model/gltf-binary', gltf: 'model/gltf+json', woff2: 'font/woff2',
  ttf: 'font/ttf', txt: 'text/plain; charset=utf-8', xml: 'application/xml',
};

function textOf(game, field) {
  const chinese = navigator.language.toLowerCase().startsWith('zh');
  const localized = chinese ? game.i18n?.['zh-CN']?.[field] : '';
  return localized || game[field] || '';
}

function formatBytes(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}

function mime(name) {
  const extension = name.split('.').pop()?.toLowerCase() || '';
  return mimeTypes[extension] || 'application/octet-stream';
}

async function loadCatalog() {
  const response = await fetch('/catalog.json');
  if (!response.ok) throw new Error('The game catalog could not be loaded.');
  return response.json();
}

function initGallery() {
  const grid = document.querySelector('#game-grid');
  const count = document.querySelector('#game-count');
  const empty = document.querySelector('#game-empty');
  const query = document.querySelector('#game-query');
  const genre = document.querySelector('#game-genre');
  const clear = document.querySelector('#game-clear');
  const form = document.querySelector('#game-filters');
  const params = new URLSearchParams(location.search);
  bindShareButton(document.querySelector('#gallery-share'), () => ({
    title: 'Play mini-games · OpenGame',
    text: '在浏览器里玩这些小游戏，也可以动手复刻，做一款自己的游戏。',
    url: new URL('/', location.origin).href,
    note: '这是游戏列表的公开链接。',
  }));

  loadCatalog().then(catalog => {
    const genres = [...new Set(catalog.games.map(game => game.genre).filter(Boolean))].sort();
    for (const name of genres) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      genre.append(option);
    }
    query.value = params.get('q') || '';
    if (genres.includes(params.get('genre') || '')) genre.value = params.get('genre');

    function render() {
      const needle = query.value.trim().toLowerCase();
      const selected = genre.value;
      const matches = catalog.games.filter(game => {
        if (selected && game.genre !== selected) return false;
        if (!needle) return true;
        return [game.id, game.title, game.description, game.genre, game.style, game.setting, textOf(game, 'title'), textOf(game, 'description')]
          .join('\n').toLowerCase().includes(needle);
      });
      const next = new URLSearchParams();
      if (needle) next.set('q', query.value.trim());
      if (selected) next.set('genre', selected);
      const search = next.toString();
      history.replaceState(null, '', search ? `/?${search}` : '/');
      try { sessionStorage.setItem(galleryKey, search ? `?${search}` : ''); } catch { /* private mode */ }
      clear.hidden = !needle && !selected;
      count.textContent = matches.length === 1 ? '1 game' : `${matches.length} games`;
      empty.hidden = matches.length > 0;
      grid.replaceChildren();
      matches.forEach((game, index) => {
        const title = textOf(game, 'title');
        const item = document.createElement('li');
        item.className = 'game-card';
        const link = document.createElement('a');
        link.className = 'game-card__open';
        link.href = `/play/${encodeURIComponent(game.id)}`;
        const media = document.createElement('span');
        media.className = 'game-card__media';
        if (game.cover) {
          const image = document.createElement('img');
          image.src = game.cover;
          image.alt = '';
          image.width = 640;
          image.height = 400;
          image.decoding = 'async';
          if (index === 0) image.fetchPriority = 'high';
          else if (index >= 6) image.loading = 'lazy';
          media.append(image);
        }
        const heading = document.createElement('h2');
        heading.className = 'game-card__title';
        heading.textContent = title;
        if (title !== game.title) heading.lang = 'zh-CN';
        const play = document.createElement('span');
        play.className = 'ui-button ui-button--primary game-card__play';
        play.textContent = 'Play';
        link.append(media, heading, play);
        const summary = document.createElement('p');
        summary.className = 'game-card__summary';
        summary.textContent = textOf(game, 'description');
        if (summary.textContent !== game.description) summary.lang = 'zh-CN';
        const meta = document.createElement('div');
        meta.className = 'game-card__meta';
        const genreBadge = document.createElement('span');
        genreBadge.className = 'ui-badge';
        genreBadge.textContent = game.genre;
        const source = document.createElement('span');
        source.className = game.mode === 'static' ? 'ui-badge ui-badge--accent' : 'ui-badge';
        source.textContent = game.mode === 'static' ? 'Included' : `Download${game.bytes ? ` · ${formatBytes(game.bytes)}` : ''}`;
        const develop = document.createElement('a');
        develop.className = 'ui-button ui-button--ghost ui-button--sm game-card__develop';
        develop.href = `/remix/${encodeURIComponent(game.id)}`;
        develop.textContent = '开发';
        develop.setAttribute('aria-label', `开发 ${title}`);
        const share = document.createElement('button');
        share.type = 'button';
        share.className = 'ui-button ui-button--ghost ui-button--sm';
        share.textContent = '分享';
        share.setAttribute('aria-label', `分享 ${title}`);
        share.addEventListener('click', () => {
          openShareSheet({
            title,
            text: textOf(game, 'description'),
            url: new URL(`/play/${encodeURIComponent(game.id)}`, location.origin).href,
            image: game.cover ? new URL(game.cover, location.origin).href : '',
            note: '这是公开的试玩页。',
          });
        });
        const actions = document.createElement('div');
        actions.className = 'game-card__actions';
        actions.append(share, develop);
        meta.append(genreBadge, source, actions);
        item.append(link, summary, meta);
        grid.append(item);
      });
    }

    query.addEventListener('input', render);
    genre.addEventListener('change', render);
    clear.addEventListener('click', () => { query.value = ''; genre.value = ''; render(); query.focus(); });
    form.addEventListener('submit', event => { event.preventDefault(); render(); });
    render();
  }).catch(error => {
    count.textContent = error instanceof Error ? error.message : 'The game catalog could not be loaded.';
  });
}

async function controlServiceWorker() {
  if (!('serviceWorker' in navigator)) throw new Error('This browser cannot store a downloaded game.');
  await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  if (navigator.serviceWorker.controller) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The game player did not become ready.')), 8000);
    navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

async function downloadBundle(game, signal, onProgress) {
  const response = await fetch(`/catalog-bundles/${game.sha256}.zip`, { signal });
  if (!response.ok) throw new Error('The catalog download failed.');
  const declared = Number(response.headers.get('content-length') || 0);
  if (game.bytes && declared && declared !== game.bytes) throw new Error('The download size does not match the catalog.');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The catalog download failed.');
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onProgress(received, declared || game.bytes || 0);
  }
  if (game.bytes && received !== game.bytes) throw new Error('The download size does not match the catalog.');
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const hash = await sha256Hex(bytes);
  if (hash !== game.sha256) throw new Error('The download did not match the published catalog.');
  return bytes;
}

async function storeBundle(id, files) {
  const cache = await caches.open(cacheName);
  const prefix = `${location.origin}/bundle/${encodeURIComponent(id)}/`;
  const stale = (await cache.keys()).filter(request => request.url.startsWith(prefix));
  await Promise.all(stale.map(request => cache.delete(request)));
  const queue = files.map(file => ({
    request: new Request(prefix + file.name.split('/').map(encodeURIComponent).join('/')),
    response: new Response(file.data, { headers: { 'content-type': mime(file.name), 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' } }),
  }));
  const workers = Array.from({ length: Math.min(8, queue.length) }, async () => {
    while (queue.length) {
      const next = queue.shift();
      if (next) await cache.put(next.request, next.response);
    }
  });
  await Promise.all(workers);
}

function initPlayer() {
  const match = /^\/play\/([A-Za-z0-9][A-Za-z0-9_-]{0,100})\/?$/.exec(location.pathname);
  const title = document.querySelector('#player-title');
  const status = document.querySelector('#player-status');
  const progress = document.querySelector('#player-progress');
  const retry = document.querySelector('#player-retry');
  const frame = document.querySelector('#player-frame');
  const missing = document.querySelector('#player-missing');
  const help = document.querySelector('#player-help');
  const controls = document.querySelector('#player-controls');
  const back = document.querySelector('.player__bar a');
  try {
    const saved = sessionStorage.getItem(galleryKey);
    if (saved) back.href = `/${saved}`;
  } catch { /* private mode */ }
  if (!match) {
    missing.hidden = false;
    missing.textContent = 'Choose a game from the catalog.';
    return;
  }
  const id = match[1];
  const shareButton = document.querySelector('#player-share');
  let shareTarget = null;
  bindShareButton(shareButton, () => shareTarget);
  let controller = new AbortController();
  addEventListener('pagehide', () => controller.abort(), { once: true });

  async function open() {
    controller.abort();
    controller = new AbortController();
    retry.hidden = true;
    frame.hidden = true;
    frame.removeAttribute('src');
    progress.hidden = true;
    missing.hidden = true;
    status.textContent = 'Loading…';
    const catalog = await loadCatalog();
    const game = catalog.games.find(entry => entry.id === id);
    if (!game) {
      status.textContent = '';
      missing.hidden = false;
      missing.textContent = 'This game is not in the catalog.';
      return;
    }
    const label = textOf(game, 'title');
    title.textContent = label;
    shareTarget = {
      title: label,
      text: textOf(game, 'description'),
      url: new URL(`/play/${encodeURIComponent(game.id)}`, location.origin).href,
      image: game.cover ? new URL(game.cover, location.origin).href : '',
      note: '这是公开的试玩页。',
    };
    if (shareButton) shareButton.hidden = false;
    const develop = document.querySelector('#player-develop');
    if (develop) {
      develop.hidden = false;
      develop.href = `/remix/${encodeURIComponent(game.id)}`;
      develop.setAttribute('aria-label', `开发 ${label}`);
    }
    if (label !== game.title) title.lang = 'zh-CN';
    document.title = `${label} · OpenGame`;
    frame.title = `${label} game`;
    const how = textOf(game, 'controls');
    if (how) {
      help.hidden = false;
      controls.textContent = how;
      if (how !== game.controls) controls.lang = 'zh-CN';
    }
    if (game.mode === 'static') {
      status.textContent = '';
      frame.hidden = false;
      frame.src = game.entry === 'index.html' ? `/games/${encodeURIComponent(game.id)}/` : `/games/${encodeURIComponent(game.id)}/${game.entry}`;
      return;
    }
    status.textContent = game.bytes > 25 * 1024 * 1024
      ? `Downloading ${formatBytes(game.bytes)}. This is a large game.`
      : `Downloading ${formatBytes(game.bytes)}…`;
    progress.hidden = false;
    progress.value = 0;
    progress.max = game.bytes || 1;
    await controlServiceWorker();
    const bytes = await downloadBundle(game, controller.signal, (received, total) => {
      progress.max = total || received;
      progress.value = received;
      status.textContent = `Downloading ${formatBytes(received)}${total ? ` of ${formatBytes(total)}` : ''}…`;
    });
    status.textContent = 'Opening game…';
    const files = await unzip(bytes);
    if (!files.some(file => file.name === game.entry)) throw new Error('This catalog game has no playable page.');
    await storeBundle(game.id, files);
    progress.hidden = true;
    status.textContent = '';
    frame.hidden = false;
    frame.src = `/bundle/${encodeURIComponent(game.id)}/${game.entry}`;
  }

  retry.addEventListener('click', () => { open().catch(fail); });
  function fail(error) {
    if (error?.name === 'AbortError') return;
    progress.hidden = true;
    frame.hidden = true;
    status.textContent = error instanceof Error ? error.message : 'The game could not be opened.';
    retry.hidden = false;
  }
  open().catch(fail);
}

if (document.body.dataset.page === 'player') initPlayer();
else initGallery();
