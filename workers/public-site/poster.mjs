/**
 * Portrait share poster. The saved picture uses the light page colors so it
 * stays readable in a chat or a feed, whatever theme the visitor is using.
 * Those colors are the picture, not a second interface theme.
 */

import { clipText, containsSecret } from './share.mjs';
import { qrMatrix } from './qr.mjs';

export const posterWidth = 1080;
export const posterHeight = 1440;
export const posterFont = '"Albert Sans", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", sans-serif';

const paper = '#fafafa';
const panel = '#ededed';
const ink = '#202020';
const muted = '#5c5c5c';
const mark = '#00ff08';
const qrInk = '#121212';

export function posterHost(url) {
  try {
    return new URL(url).host || 'game.loohcs.com';
  } catch {
    return 'game.loohcs.com';
  }
}

export function posterPath(url) {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`;
    if (!path || path === '/' || containsSecret(path)) return '';
    return path.length > 36 ? `${path.slice(0, 35)}…` : path;
  } catch {
    return '';
  }
}

export function posterFilename(title) {
  const slug = String(title || 'poster').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').trim().slice(0, 24) || 'poster';
  return `opengame-${slug}.png`;
}

function safeCover(image) {
  if (typeof image !== 'string' || !image || containsSecret(image)) return '';
  if (/^(?:data|blob|javascript):/i.test(image)) return '';
  try {
    const url = new URL(image, 'https://game.loohcs.com');
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  } catch {
    return '';
  }
  return image;
}

export function posterContent({ title = '', text = '', url = '', image = '' } = {}) {
  const rawTitle = clipText(title, 80);
  const rawText = clipText(text, 160);
  const safeTitle = !rawTitle || containsSecret(rawTitle) ? '小游戏' : rawTitle;
  const safeText = !rawText || containsSecret(rawText) ? '' : rawText;
  return {
    width: posterWidth,
    height: posterHeight,
    title: safeTitle,
    description: safeText,
    url: String(url || ''),
    qrText: String(url || ''),
    host: posterHost(url),
    path: posterPath(url),
    brand: 'OpenGame',
    hint: '扫码玩游戏',
    fallbackHint: '打开链接玩游戏',
    note: '也可以动手复刻，做一款自己的游戏',
    cover: safeCover(image),
    filename: posterFilename(!rawTitle || containsSecret(rawTitle) ? '小游戏' : rawTitle),
  };
}

export function posterLayout() {
  return {
    padding: 64,
    cover: { x: 64, y: 64, w: 952, h: 680, radius: 36 },
    title: { x: 64, y: 784, width: 952, size: 64, line: 76, maxLines: 2 },
    description: { x: 64, y: 956, width: 952, size: 32, line: 46, maxLines: 2 },
    qr: { x: 64, y: 1072, size: 300 },
    copy: {
      x: 400,
      width: 616,
      hint: 1084,
      hintSize: 36,
      note: 1136,
      noteSize: 26,
      noteLine: 38,
      noteMaxLines: 2,
      brand: 1228,
      brandSize: 34,
      host: 1276,
      hostSize: 26,
      path: 1320,
      pathSize: 22,
    },
  };
}

export function posterPlan(content, { coverLoaded = false } = {}) {
  const showCover = Boolean(coverLoaded && content.cover);
  return {
    width: content.width,
    height: content.height,
    cover: showCover ? content.cover : '',
    hero: showCover ? '' : content.title,
    title: content.title,
    description: content.description,
    qrText: content.qrText,
    brand: content.brand,
    host: content.host,
    path: content.path,
    hint: content.hint,
    fallbackHint: content.fallbackHint,
    note: content.note,
  };
}

function firstGrapheme(text) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const next = new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text)[Symbol.iterator]().next();
    if (next.value?.segment) return next.value.segment;
  }
  return Array.from(text)[0] || '玩';
}

function wrapText(ctx, text, maxWidth, maxLines) {
  const chars = Array.from(text || '');
  if (!chars.length || maxLines < 1) return [];
  const lines = [];
  let current = '';
  let index = 0;
  while (index < chars.length && lines.length < maxLines) {
    const next = current + chars[index];
    if (current && ctx.measureText(next).width > maxWidth) {
      lines.push(current);
      current = '';
      continue;
    }
    current = next;
    index += 1;
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (index < chars.length && lines.length) {
    let last = lines.at(-1);
    while (last && ctx.measureText(`${last}…`).width > maxWidth) last = Array.from(last).slice(0, -1).join('');
    lines[lines.length - 1] = `${last}…`;
  }
  return lines.filter(Boolean);
}

function traceRoundRect(ctx, x, y, w, h, radius) {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fillRound(ctx, x, y, w, h, radius, color) {
  ctx.fillStyle = color;
  traceRoundRect(ctx, x, y, w, h, radius);
  ctx.fill();
}

function paintQr(ctx, text, x, y, size) {
  let matrix;
  try {
    matrix = qrMatrix(text);
  } catch {
    return false;
  }
  const quiet = 4;
  const cell = size / (matrix.length + quiet * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x, y, size, size);
  ctx.fillStyle = qrInk;
  for (let row = 0; row < matrix.length; row += 1) {
    for (let column = 0; column < matrix.length; column += 1) {
      if (!matrix[row][column]) continue;
      ctx.fillRect(x + (column + quiet) * cell, y + (row + quiet) * cell, cell + 0.4, cell + 0.4);
    }
  }
  return true;
}

export function paintPoster(ctx, content, cover) {
  const layout = posterLayout();
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, content.width, content.height);
  const box = layout.cover;
  ctx.save();
  traceRoundRect(ctx, box.x, box.y, box.w, box.h, box.radius);
  ctx.clip();
  if (cover && cover.width && cover.height) {
    ctx.fillStyle = panel;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    const scale = Math.max(box.w / cover.width, box.h / cover.height);
    const sw = box.w / scale;
    const sh = box.h / scale;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(cover, (cover.width - sw) / 2, (cover.height - sh) / 2, sw, sh, box.x, box.y, box.w, box.h);
  } else {
    ctx.fillStyle = panel;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.fillStyle = mark;
    ctx.fillRect(box.x, box.y, 18, box.h);
    ctx.fillStyle = ink;
    ctx.font = `600 220px ${posterFont}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(firstGrapheme(content.title), box.x + box.w / 2, box.y + box.h / 2);
  }
  ctx.restore();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = ink;
  ctx.font = `600 ${layout.title.size}px ${posterFont}`;
  const titleLines = wrapText(ctx, content.title, layout.title.width, layout.title.maxLines);
  titleLines.forEach((line, index) => {
    ctx.fillText(line, layout.title.x, layout.title.y + index * layout.title.line);
  });

  ctx.fillStyle = muted;
  ctx.font = `400 ${layout.description.size}px ${posterFont}`;
  const descriptionLines = wrapText(ctx, content.description, layout.description.width, layout.description.maxLines);
  descriptionLines.forEach((line, index) => {
    ctx.fillText(line, layout.description.x, layout.description.y + index * layout.description.line);
  });

  ctx.imageSmoothingEnabled = false;
  const drewQr = paintQr(ctx, content.qrText, layout.qr.x, layout.qr.y, layout.qr.size);
  const copy = layout.copy;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = ink;
  ctx.font = `600 ${copy.hintSize}px ${posterFont}`;
  ctx.fillText(drewQr ? content.hint : content.fallbackHint, copy.x, copy.hint);
  ctx.fillStyle = muted;
  ctx.font = `400 ${copy.noteSize}px ${posterFont}`;
  const noteLines = wrapText(ctx, content.note, copy.width, copy.noteMaxLines);
  noteLines.forEach((line, index) => {
    ctx.fillText(line, copy.x, copy.note + index * copy.noteLine);
  });
  ctx.fillStyle = ink;
  ctx.font = `600 ${copy.brandSize}px ${posterFont}`;
  ctx.fillText(content.brand, copy.x, copy.brand);
  ctx.fillStyle = muted;
  ctx.font = `400 ${copy.hostSize}px ${posterFont}`;
  ctx.fillText(content.host, copy.x, copy.host);
  if (content.path) {
    ctx.font = `400 ${copy.pathSize}px ${posterFont}`;
    ctx.fillText(content.path, copy.x, copy.path);
  }
}
