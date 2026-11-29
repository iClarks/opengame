/**
 * Build a self-contained preview document for a draft.
 * The studio loads it in an iframe sandboxed without allow-same-origin, so the
 * game cannot read the parent page, its storage, or its cookies. Assets are
 * data URLs inside that document: a unique origin cannot fetch the parent site.
 */

export const previewSandbox = 'allow-scripts allow-pointer-lock';
export const maxPreviewBytes = 48 * 1024 * 1024;

const textExtensions = new Set(['html', 'htm', 'css', 'js', 'mjs', 'cjs', 'json', 'svg', 'txt', 'md', 'xml', 'csv', 'glsl']);
const skippedInMap = new Set(['html', 'htm', 'css', 'js', 'mjs', 'cjs', 'md']);
const mimeTypes = {
  html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  ico: 'image/x-icon', wasm: 'application/wasm', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav',
  mp4: 'video/mp4', webm: 'video/webm', glb: 'model/gltf-binary', gltf: 'model/gltf+json', woff2: 'font/woff2',
  ttf: 'font/ttf', txt: 'text/plain', xml: 'application/xml', csv: 'text/csv',
};

const previewCsp = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data: blob:',
  'connect-src data: blob:',
  "worker-src blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
].join('; ');

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function extensionOf(name) {
  const match = /\.([A-Za-z0-9]+)$/.exec(name);
  return match ? match[1].toLowerCase() : '';
}

export function isTextPath(name) {
  return textExtensions.has(extensionOf(name));
}

export function mimeFor(name) {
  return mimeTypes[extensionOf(name)] || 'application/octet-stream';
}

export function decodeText(data) {
  return new TextDecoder().decode(data);
}

export function normalizeDraftPath(value) {
  if (typeof value !== 'string') return '';
  let path = value.trim().split('#')[0].split('?')[0].replace(/^\.\//, '').replace(/^\/+/, '');
  try { path = decodeURIComponent(path); } catch { return ''; }
  return path;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function toDataUrl(bytes, mime) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < view.length; index += chunk) {
    binary += String.fromCharCode.apply(null, view.subarray(index, index + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/** Replace quoted paths and CSS url() values that name a draft file. Partial concatenations stay intact. */
export function rewriteResourceReferences(source, urls) {
  const names = [...urls.keys()].sort((left, right) => right.length - left.length);
  let output = source;
  for (const name of names) {
    const url = urls.get(name);
    const pattern = new RegExp(`url\\(\\s*(['"]?)(?:\\.\\/)?${escapeRegExp(name)}\\1\\s*\\)|(['"\`])(?:\\.\\/)?${escapeRegExp(name)}\\2`, 'g');
    output = output.replace(pattern, match => {
      if (match.startsWith('url')) {
        const quote = match.includes('"') ? '"' : match.includes("'") ? "'" : '';
        return `url(${quote}${url}${quote})`;
      }
      return `${match[0]}${url}${match[0]}`;
    });
  }
  return output;
}

function assetMap(files) {
  let mappedBytes = 0;
  const urls = new Map();
  for (const file of files) {
    if (skippedInMap.has(extensionOf(file.name))) continue;
    mappedBytes += file.data.byteLength;
    if (mappedBytes > maxPreviewBytes) throw fail('preview-too-large');
    urls.set(file.name, toDataUrl(file.data, mimeFor(file.name)));
  }
  return urls;
}

function inlineStylesheets(html, files, urls) {
  return html.replace(/<link\b[^>]*>/gi, tag => {
    if (!/\brel\s*=\s*(['"])stylesheet\1/i.test(tag) && !/\bstylesheet\b/i.test(tag)) return tag;
    const href = /\bhref\s*=\s*(['"])([^'"]+)\1/i.exec(tag);
    if (!href) return tag;
    const file = files.get(normalizeDraftPath(href[2]));
    if (!file) return tag;
    const css = rewriteResourceReferences(decodeText(file.data), urls).replace(/<\/style/gi, '<\\/style');
    return `<style>${css}</style>`;
  });
}

function takeScripts(html) {
  const scripts = [];
  const shell = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (tag, attributes, body) => {
    const token = `\u0000OG_SCRIPT_${scripts.length}\u0000`;
    scripts.push({ attributes, body });
    return token;
  });
  return { shell, scripts };
}

function restoreScripts(shell, scripts, files) {
  return shell.replace(/\u0000OG_SCRIPT_(\d+)\u0000/g, (token, index) => {
    const script = scripts[Number(index)];
    const source = /\bsrc\s*=\s*(['"])([^'"]+)\1/i.exec(script.attributes);
    let code = script.body || '';
    if (source) {
      const file = files.get(normalizeDraftPath(source[2]));
      if (!file) return token;
      code = decodeText(file.data);
    }
    const type = /\btype\s*=\s*(['"])([^'"]+)\1/i.exec(script.attributes);
    const typeAttribute = type ? ` type="${type[2].replace(/"/g, '')}"` : '';
    return `<script${typeAttribute}>${code.replace(/<\/script/gi, '<\\/script')}</script>`;
  });
}

function injectHook(html, urls) {
  const json = JSON.stringify(Object.fromEntries(urls)).replace(/</g, '\\u003c');
  const hook = `<meta http-equiv="Content-Security-Policy" content="${previewCsp}">` +
    '<script>(function(){' +
    `const files=${json};` +
    'function mapUrl(value){if(typeof value!=="string")return value;const raw=value.trim();if(/^(?:blob:|data:|https?:|mailto:|javascript:)/i.test(raw))return value;let path=raw.split("#")[0].split("?")[0].replace(/^\\.\\//,"").replace(/^\\/+/,"");try{path=decodeURIComponent(path)}catch(error){return value}return Object.prototype.hasOwnProperty.call(files,path)?files[path]:value}' +
    'function patch(proto,prop){const desc=Object.getOwnPropertyDescriptor(proto,prop);if(!desc||!desc.set||!desc.get)return;Object.defineProperty(proto,prop,{configurable:true,enumerable:desc.enumerable,get(){return desc.get.call(this)},set(value){desc.set.call(this,mapUrl(value))}})}' +
    'if(window.HTMLImageElement)patch(HTMLImageElement.prototype,"src");' +
    'if(window.HTMLScriptElement)patch(HTMLScriptElement.prototype,"src");' +
    'if(window.HTMLMediaElement)patch(HTMLMediaElement.prototype,"src");' +
    'if(window.HTMLSourceElement)patch(HTMLSourceElement.prototype,"src");' +
    'const fetch0=window.fetch.bind(window);window.fetch=function(input,init){if(typeof input==="string")return fetch0(mapUrl(input),init);return fetch0(input,init)};' +
    'const open=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(method,url){const args=[].slice.call(arguments);if(typeof url==="string")args[1]=mapUrl(url);return open.apply(this,args)};' +
    'const setAttribute=Element.prototype.setAttribute;Element.prototype.setAttribute=function(name,value){if(typeof name==="string"&&/^(src|href|poster)$/i.test(name)&&typeof value==="string")value=mapUrl(value);return setAttribute.call(this,name,value)};' +
    '})();</script>';
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, match => `${match}${hook}`);
  return `${hook}${html}`;
}

export function buildPreviewDocument(files, entry = 'index.html') {
  const safeEntry = normalizeDraftPath(entry);
  const byName = new Map(files.map(file => [file.name, file]));
  const entryFile = byName.get(safeEntry);
  if (!entryFile || !isTextPath(safeEntry)) throw fail('missing-entry');
  const urls = assetMap(files);
  const extracted = takeScripts(decodeText(entryFile.data));
  let shell = inlineStylesheets(extracted.shell, byName, urls);
  shell = rewriteResourceReferences(shell, urls);
  shell = restoreScripts(shell, extracted.scripts, byName);
  return injectHook(shell, urls);
}
