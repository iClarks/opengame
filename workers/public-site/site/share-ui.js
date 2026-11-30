import { qrSvg } from './qr.mjs';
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

function qrBlock(url) {
  const block = document.createElement('div');
  block.className = 'share-qr';
  try {
    block.innerHTML = qrSvg(url);
  } catch {
    const fallback = document.createElement('p');
    fallback.textContent = '链接太长，二维码放不下。请复制链接。';
    block.append(fallback);
  }
  return block;
}

export function openShareSheet(options) {
  const root = sheet();
  let current = {
    title: options.title || document.title,
    text: options.text || '',
    url: options.url,
    image: options.image || '',
  };
  let note = options.note || '拿到链接的人都能打开。';
  let published = false;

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
    const link = document.createElement('input');
    link.className = 'share-link';
    link.readOnly = true;
    link.value = current.url;
    link.setAttribute('aria-label', '链接');

    const actions = document.createElement('div');
    actions.className = 'share-actions';
    if (!isWeChatBrowser(navigator.userAgent) && typeof navigator.share === 'function') {
      const system = document.createElement('button');
      system.type = 'button';
      system.className = 'ui-button ui-button--primary';
      system.textContent = '用系统分享';
      system.addEventListener('click', async () => {
        const payload = { title: current.title, text: current.text, url: current.url };
        try {
          if (typeof navigator.canShare === 'function' && !navigator.canShare(payload)) throw new Error('unsupported');
          await navigator.share(payload);
          render('已打开系统分享。');
        } catch (error) {
          if (error?.name !== 'AbortError') render('系统分享没有打开，可以复制链接。');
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
        render('请手动复制上面的链接。');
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
    status.textContent = statusText;
    root.append(heading, guide, about, link, actions);
    if (options.publish && !published) {
      const hint = document.createElement('p');
      hint.textContent = options.publishHint || '发布后会得到一个公开链接。模型密钥和模型配置不会上传。';
      const publish = document.createElement('button');
      publish.type = 'button';
      publish.className = 'ui-button ui-button--primary';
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
          render('已发布。拿到链接的人都能玩。');
        } catch (error) {
          publish.disabled = false;
          status.textContent = shareErrorText(error?.code);
        }
      });
      root.append(hint, publish);
    }
    root.append(networks, qrBlock(current.url), status);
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
