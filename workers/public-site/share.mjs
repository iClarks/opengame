/**
 * Public link cards and remix snapshots.
 * A snapshot is the draft files a visitor chooses to publish. It is not a
 * WeChat, TikTok, or Douyin release, and it must not carry model keys.
 */

import { safeDraftPath } from './drafts.mjs';

export const maxShareBytes = 8 * 1024 * 1024;
export const maxShareFiles = 400;
export const maxShareFileBytes = 8 * 1024 * 1024;
export const maxShareRequestBytes = 12 * 1024 * 1024;
export const shareIdPattern = /^[A-Za-z0-9_-]{22}$/;

const textExtensions = new Set(['html', 'htm', 'css', 'js', 'mjs', 'cjs', 'json', 'svg', 'txt', 'md', 'xml', 'csv', 'glsl']);
const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
const allowedExtensions = new Set([
  ...textExtensions,
  ...imageExtensions,
  'ico', 'wasm', 'mp3', 'ogg', 'wav', 'mp4', 'webm', 'glb', 'gltf', 'woff', 'woff2', 'ttf', 'otf', 'bin', 'data', 'atlas', 'plist',
]);

const blockedNames = new Set([
  '.env', '.npmrc', '.netrc', 'credentials.json', 'secrets.json', 'service-account.json', 'auth.json',
  'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa',
]);

const secretPatterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9]{20,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:OPENAI|ANTHROPIC|GEMINI|DEEPSEEK|OPENROUTER|AWS|CLOUDFLARE)_(?:API_)?(?:KEY|TOKEN|SECRET)\s*[:=]\s*\S+/i,
  /["'](?:api[_-]?key|apiKey|access[_-]?token|x-api-key)["']\s*:\s*["'][^"']{12,}["']/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/,
];

const payloadKeys = new Set(['title', 'description', 'templateId', 'entry', 'files']);

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function asDraftPath(value) {
  try {
    return safeDraftPath(value);
  } catch {
    throw fail('invalid-snapshot');
  }
}

function extensionOf(name) {
  const match = /\.([A-Za-z0-9]+)$/.exec(name);
  return match ? match[1].toLowerCase() : '';
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

export function isWeChatBrowser(userAgent = '') {
  return /MicroMessenger/i.test(String(userAgent));
}

const shareErrors = {
  'storage-unconfigured': '网站还没准备好公开保存作品。可以先下载压缩包。',
  'secret-rejected': '草稿里像是有密钥或模型配置，已停止发布。请删掉后再转发。',
  'too-large': '这份草稿太大，公开页面放不下。可以下载压缩包。',
  'invalid-snapshot': '这份草稿没法发布。',
  'rate-limited': '发布太频繁了，请过一会儿再试。',
  'cross-origin': '只能从本站页面发布。',
  'store-failed': '没有发布成功。请稍后再试。',
};

export function shareErrorText(code) {
  return shareErrors[code] || shareErrors['store-failed'];
}

export function isIosBrowser(userAgent = '') {
  const ua = String(userAgent);
  if (isWeChatBrowser(ua)) return false;
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua));
}

/** How 保存海报 should behave. A webpage cannot write the Photos library itself. */
export function albumSavePlan({ userAgent = '', canShareImage = false, imageUrl = '' } = {}) {
  const networkImage = /^https?:\/\//i.test(imageUrl);
  if (isWeChatBrowser(userAgent)) {
    return {
      mode: 'wechat-long-press',
      claimsAlbum: false,
      usesDownload: false,
      status: networkImage
        ? '请长按海报，选择「保存图片」放入相册。也可以发给好友、群或朋友圈。'
        : '请长按海报。若没有「保存图片」，用右上角「···」打开系统菜单，再选存储图像。',
      hint: '长按海报，选择「保存图片」放入相册，或发送给好友、群、朋友圈。',
    };
  }
  if (isIosBrowser(userAgent) && canShareImage) {
    return {
      mode: 'ios-share-sheet',
      claimsAlbum: false,
      usesDownload: false,
      status: '已打开系统分享。请选择「存储图像」，图片才会进入相册。',
      hint: '点「保存海报」，在系统菜单里选择「存储图像」。',
    };
  }
  return {
    mode: 'download',
    claimsAlbum: false,
    usesDownload: true,
    status: networkImage
      ? '已开始下载到文件，还没有放进相册。请长按海报，选择「保存图片」。'
      : '已开始下载到文件，还没有放进相册。',
    hint: networkImage
      ? '长按海报可以选择「保存图片」，放进相册。'
      : '点「保存海报」会下载到文件。手机上请长按图片，再选择保存到相册。',
  };
}

export function wechatGuide(inWeChat) {
  if (inWeChat) {
    return '长按海报，选择「保存图片」即可放入相册，也可以发给好友、群或朋友圈。网页不能替你打开好友列表。';
  }
  return '点「保存海报」。苹果手机请在系统菜单里选择「存储图像」，图片才会进入相册。也可以长按海报保存。';
}

function encode(value) {
  return encodeURIComponent(String(value || ''));
}

export function shareActions({ title = '', text = '', url, image = '' }) {
  const link = String(url || '');
  const heading = String(title || link);
  const summary = String(text || '');
  const picture = String(image || '');
  return [
    { id: 'weibo', label: '微博', href: `https://service.weibo.com/share/share.php?url=${encode(link)}&title=${encode(heading)}&pic=${encode(picture)}` },
    { id: 'qq', label: 'QQ', href: `https://connect.qq.com/widget/shareqq/index.html?url=${encode(link)}&title=${encode(heading)}&summary=${encode(summary)}&pics=${encode(picture)}` },
    { id: 'x', label: 'X', href: `https://twitter.com/intent/tweet?url=${encode(link)}&text=${encode(heading)}` },
    { id: 'facebook', label: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${encode(link)}` },
    { id: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/?text=${encode(`${heading} ${link}`.trim())}` },
    { id: 'telegram', label: 'Telegram', href: `https://t.me/share/url?url=${encode(link)}&text=${encode(heading)}` },
    { id: 'email', label: '邮件', href: `mailto:?subject=${encode(heading)}&body=${encode(summary ? `${summary}\n${link}` : link)}` },
  ];
}

export function clipText(value, max) {
  return String(value || '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function homeShareMeta(origin) {
  return {
    title: 'Play mini-games · OpenGame',
    description: '在浏览器里玩这些小游戏，也可以复制一份自己改，再把链接转发给朋友。',
    url: new URL('/', origin).href,
    image: '',
  };
}

export function gameShareMeta(game, origin, kind) {
  const title = game?.i18n?.['zh-CN']?.title || game?.title || game?.id || 'OpenGame';
  const description = clipText(game?.i18n?.['zh-CN']?.description || game?.description || '在浏览器里玩这个小游戏。', 180);
  const path = kind === 'remix' ? `/remix/${game.id}` : `/play/${game.id}`;
  const image = game?.cover ? new URL(game.cover, origin).href : '';
  const pageTitle = kind === 'remix' ? `${title} · 开发 · OpenGame` : `${title} · OpenGame`;
  return { title: pageTitle, description, url: new URL(path, origin).href, image };
}

export function applyShareMeta(html, meta) {
  const tags = [
    `<meta name="description" content="${escapeHtml(meta.description)}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:title" content="${escapeHtml(meta.title)}">`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}">`,
    `<meta property="og:url" content="${escapeHtml(meta.url)}">`,
    meta.image ? `<meta property="og:image" content="${escapeHtml(meta.image)}">` : '',
    `<meta name="twitter:card" content="${meta.image ? 'summary_large_image' : 'summary'}">`,
    `<meta name="twitter:title" content="${escapeHtml(meta.title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}">`,
    meta.image ? `<meta name="twitter:image" content="${escapeHtml(meta.image)}">` : '',
  ].filter(Boolean).join('');
  let output = String(html).replace(/<meta\b[^>]*\b(?:name|property)\s*=\s*["'](?:description|og:[^"']+|twitter:[^"']+)["'][^>]*>\s*/gi, '');
  const title = `<title>${escapeHtml(meta.title)}</title>`;
  if (/<title>[^<]*<\/title>/i.test(output)) output = output.replace(/<title>[^<]*<\/title>/i, title);
  if (/<head\b[^>]*>/i.test(output)) {
    const headTags = /<title>/i.test(output) ? tags : `${title}${tags}`;
    return output.replace(/<head\b[^>]*>/i, match => `${match}${headTags}`);
  }
  return `<!DOCTYPE html><html><head>${title}${tags}</head><body>${output.replace(title, '')}</body></html>`;
}

function blockedFileName(path) {
  const base = path.split('/').pop().toLowerCase();
  if (blockedNames.has(base) || base.startsWith('.env.') || base.startsWith('.env')) return true;
  return /\.(?:pem|p12|pfx|key)$/.test(base);
}

export function containsSecret(value) {
  const text = typeof value === 'string' ? value : new TextDecoder('utf-8', { fatal: false }).decode(value);
  return secretPatterns.some(pattern => pattern.test(text));
}

function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < view.length; index += chunk) {
    binary += String.fromCharCode(...view.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function decodeBase64(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw fail('invalid-snapshot');
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function chooseCover(files) {
  const images = files.filter(file => imageExtensions.has(extensionOf(file.path)) && file.bytes.byteLength <= 1024 * 1024);
  images.sort((left, right) => coverScore(right.path) - coverScore(left.path));
  return images[0]?.path || '';
}

function coverScore(path) {
  const extension = extensionOf(path);
  let score = extension === 'png' || extension === 'jpg' || extension === 'jpeg' ? 4 : 1;
  if (/(^|\/)(?:cover|poster|thumbnail|preview|icon)\./i.test(path)) score += 10;
  return score;
}

export function parseSharePayload(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('invalid-snapshot');
  for (const key of Object.keys(input)) {
    if (!payloadKeys.has(key)) throw fail('secret-rejected');
  }
  const title = clipText(input.title, 80);
  const description = clipText(input.description, 180);
  if (!title) throw fail('invalid-snapshot');
  if (containsSecret(title) || containsSecret(description)) throw fail('secret-rejected');
  let templateId = '';
  if (input.templateId != null && input.templateId !== '') {
    templateId = String(input.templateId);
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/.test(templateId)) throw fail('invalid-snapshot');
  }
  if (!Array.isArray(input.files) || input.files.length === 0 || input.files.length > maxShareFiles) throw fail('invalid-snapshot');
  const entry = asDraftPath(input.entry || 'index.html');
  if (!/^(?:html|htm)$/.test(extensionOf(entry))) throw fail('invalid-snapshot');
  const files = [];
  const seen = new Set();
  let total = 0;
  for (const file of input.files) {
    if (!file || typeof file !== 'object' || Array.isArray(file)) throw fail('invalid-snapshot');
    const extra = Object.keys(file).filter(key => key !== 'path' && key !== 'text' && key !== 'base64');
    if (extra.length) throw fail('secret-rejected');
    const path = asDraftPath(file.path);
    if (seen.has(path) || blockedFileName(path)) throw fail(blockedFileName(path) ? 'secret-rejected' : 'invalid-snapshot');
    const extension = extensionOf(path);
    if (!allowedExtensions.has(extension)) throw fail('invalid-snapshot');
    const hasText = typeof file.text === 'string';
    const hasBase64 = typeof file.base64 === 'string';
    if (hasText === hasBase64) throw fail('invalid-snapshot');
    const bytes = hasText ? new TextEncoder().encode(file.text) : decodeBase64(file.base64);
    if (bytes.byteLength > maxShareFileBytes) throw fail('too-large');
    total += bytes.byteLength;
    if (total > maxShareBytes) throw fail('too-large');
    if (containsSecret(bytes)) throw fail('secret-rejected');
    seen.add(path);
    files.push({ path, bytes });
  }
  if (!seen.has(entry)) throw fail('invalid-snapshot');
  return { title, description, templateId, entry, files, cover: chooseCover(files) };
}

export function snapshotFromDraft(draft, { description = '' } = {}) {
  const files = (draft?.files || []).map(file => {
    const path = safeDraftPath(file.name);
    const bytes = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
    if (textExtensions.has(extensionOf(path))) return { path, text: new TextDecoder().decode(bytes) };
    return { path, base64: bytesToBase64(bytes) };
  });
  const payload = {
    title: draft?.title || draft?.templateId || '未命名',
    description,
    templateId: draft?.templateId || '',
    entry: draft?.entry || 'index.html',
    files,
  };
  parseSharePayload(payload);
  return payload;
}

export function newShareId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
