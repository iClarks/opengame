import { paintPoster, posterContent } from './poster.mjs';
import { isWeChatBrowser, shareActions, shareErrorText, wechatGuide } from './share.mjs';

let dialog = null;

function sheet() {
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.className = 'share-sheet';
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
  document.body.append(dialog);
  return dialog;
}

function loadCover(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(() => {
      image.onload = null;
      image.onerror = null;
      reject(new Error('cover'));
    }, 4000);
    image.onload = () => {
      clearTimeout(timer);
      resolve(image);
    };
    image.onerror = () => {
      clearTimeout(timer);
      reject(new Error('cover'));
    };
    image.crossOrigin = 'anonymous';
    image.src = src;
  });
}

function canvasBlob(content, cover) {
  const canvas = document.createElement('canvas');
  canvas.width = content.width;
  canvas.height = content.height;
  paintPoster(canvas.getContext('2d'), content, cover);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

async function renderPosterBlob(content) {
  let cover = null;
  if (content.cover) {
    try {
      cover = await loadCover(content.cover);
    } catch {
      cover = null;
    }
  }
  const blob = await canvasBlob(content, cover);
  if (blob) return blob;
  if (cover) {
    const plain = await canvasBlob(content, null);
    if (plain) return plain;
  }
  throw new Error('poster');
}

function savePoster(url, filename) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

export function openShareSheet(options) {
  const root = sheet();
  if (root._posterUrl) URL.revokeObjectURL(root._posterUrl);
  let current = {
    title: options.title || document.title,
    text: options.text || '',
    url: options.url,
    image: options.image || '',
  };
  let note = options.note || '拿到链接的人都能打开。';
  let published = false;
  let posterUrl = '';
  let posterBlob = null;
  let posterName = 'opengame-poster.png';
  let posterKey = '';
  let posterError = '';
  let pendingKey = '';
  root._posterUrl = '';

  function rememberPoster(url) {
    if (posterUrl && posterUrl !== url) URL.revokeObjectURL(posterUrl);
    posterUrl = url;
    root._posterUrl = url;
  }

  async function ensurePoster() {
    const key = `${current.url}\n${current.title}\n${current.text}\n${current.image}`;
    if (pendingKey === key || (posterKey === key && (posterBlob || posterError))) return;
    pendingKey = key;
    posterError = '';
    const content = posterContent({
      title: current.title,
      text: current.text,
      url: current.url,
      image: current.image,
    });
    posterName = content.filename;
    try {
      const blob = await renderPosterBlob(content);
      if (pendingKey !== key) return;
      posterBlob = blob;
      posterKey = key;
      rememberPoster(URL.createObjectURL(blob));
    } catch {
      if (pendingKey !== key) return;
      posterBlob = null;
      posterKey = key;
      rememberPoster('');
      posterError = '海报没有生成，仍可以复制链接。';
    }
  }

  function render(statusText = '') {
    root.replaceChildren();
    const heading = document.createElement('h2');
    heading.id = 'share-heading';
    heading.textContent = '转发';
    root.setAttribute('aria-labelledby', 'share-heading');

    const guide = document.createElement('p');
    guide.textContent = wechatGuide(isWeChatBrowser(navigator.userAgent));
    const about = document.createElement('p');
    about.textContent = note;

    const preview = document.createElement('div');
    preview.className = 'share-poster';
    if (posterUrl) {
      const image = document.createElement('img');
      image.src = posterUrl;
      image.alt = `海报：${current.title}`;
      image.width = 1080;
      image.height = 1440;
      preview.append(image);
      const press = document.createElement('p');
      press.className = 'share-poster-hint';
      press.textContent = isWeChatBrowser(navigator.userAgent)
        ? '长按海报，保存或发送给好友、群、朋友圈。'
        : '这是竖版海报。保存后即可发送图片。';
      preview.append(press);
    } else {
      const pending = document.createElement('p');
      pending.textContent = posterError || '正在生成海报…';
      preview.append(pending);
    }

    const actions = document.createElement('div');
    actions.className = 'share-actions';
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'ui-button ui-button--primary';
    save.textContent = '保存海报';
    save.disabled = !posterBlob;
    save.addEventListener('click', () => {
      if (!posterUrl) return;
      savePoster(posterUrl, posterName);
      render('海报已开始保存。');
    });
    actions.append(save);
    if (!isWeChatBrowser(navigator.userAgent) && typeof navigator.share === 'function') {
      const system = document.createElement('button');
      system.type = 'button';
      system.className = 'ui-button ui-button--primary';
      system.textContent = '分享海报';
      system.disabled = !posterBlob;
      system.addEventListener('click', async () => {
        if (!posterBlob) return;
        const file = new File([posterBlob], posterName, { type: 'image/png' });
        const payload = { files: [file], title: current.title, text: current.text };
        try {
          if (typeof navigator.canShare === 'function' && !navigator.canShare(payload)) {
            render('这台浏览器不能直接发送图片，请先保存海报。');
            return;
          }
          await navigator.share(payload);
          render('已打开系统分享。');
        } catch (error) {
          if (error?.name !== 'AbortError') render('图片没有发出去，请先保存海报。');
        }
      });
      actions.append(system);
    }
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'ui-button ui-button--ghost';
    copy.textContent = '复制链接';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(current.url);
        render('链接已复制。');
      } catch {
        render('请手动复制下面的链接。');
        const field = root.querySelector('.share-link');
        field?.focus();
        field?.select();
      }
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'ui-button ui-button--ghost';
    close.textContent = '关闭';
    close.addEventListener('click', () => root.close());
    actions.append(copy, close);

    const link = document.createElement('input');
    link.className = 'share-link';
    link.readOnly = true;
    link.value = current.url;
    link.setAttribute('aria-label', '链接');

    const networks = document.createElement('div');
    networks.className = 'share-actions';
    for (const action of shareActions(current)) {
      const anchor = document.createElement('a');
      anchor.className = 'ui-button ui-button--ghost';
      anchor.href = action.href;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.textContent = action.label;
      networks.append(anchor);
    }

    const status = document.createElement('p');
    status.className = 'share-status';
    status.setAttribute('role', 'status');
    status.textContent = statusText || posterError;

    root.append(heading, guide, about, preview, actions, link);
    if (options.publish && !published) {
      const hint = document.createElement('p');
      hint.textContent = options.publishHint || '发布后会得到一个公开链接。模型密钥和模型配置不会上传。';
      const publish = document.createElement('button');
      publish.type = 'button';
      publish.className = 'ui-button ui-button--ghost';
      publish.textContent = options.publishLabel || '发布当前草稿';
      publish.addEventListener('click', async () => {
        publish.disabled = true;
        status.textContent = '正在发布…';
        try {
          const next = await options.publish();
          current = {
            title: next.title || current.title,
            text: next.description || next.text || '',
            url: next.url,
            image: next.image || '',
          };
          published = true;
          note = '这是公开链接。拿到的人都能玩。模型密钥没有上传。';
          pendingKey = '';
          posterKey = '';
          posterBlob = null;
          render('已发布。海报会换成这个公开链接。');
          ensurePoster().then(() => render('已发布。拿到链接的人都能玩。'));
        } catch (error) {
          publish.disabled = false;
          status.textContent = shareErrorText(error?.code);
        }
      });
      root.append(hint, publish);
    }
    root.append(networks, status);
    if (!posterBlob && !posterError) ensurePoster().then(() => render(statusText));
  }

  render();
  if (!root.open) root.showModal();
}

export function bindShareButton(button, getOptions) {
  if (!button) return;
  button.addEventListener('click', () => {
    const next = getOptions();
    if (next?.url) openShareSheet(next);
  });
}
