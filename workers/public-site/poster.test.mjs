import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { qrMatrix } from './qr.mjs';
import { paintPoster, posterContent, posterHeight, posterLayout, posterPlan, posterWidth } from './poster.mjs';
import { albumSavePlan } from './share.mjs';

const url = 'https://game.loohcs.com/play/tidebreaker';

function recorder() {
  const ops = [];
  const ctx = {
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
    imageSmoothingEnabled: false,
    measureText(text) { return { width: Array.from(text).length * 32 }; },
    fillRect(x, y, w, h) { ops.push({ op: 'fillRect', fillStyle: this.fillStyle, x, y, w, h }); },
    fillText(text, x, y) { ops.push({ op: 'fillText', text, x, y, font: this.font }); },
    drawImage() { ops.push({ op: 'drawImage' }); },
    beginPath() {},
    moveTo() {},
    arcTo() {},
    closePath() {},
    clip() {},
    fill() { ops.push({ op: 'fill', fillStyle: this.fillStyle }); },
    save() {},
    restore() {},
  };
  return { ctx, ops };
}

test('a portrait poster carries the title, description, public URL, and brand', () => {
  const content = posterContent({
    title: '破潮者',
    text: '守住这道浪。',
    url,
    image: 'https://game.loohcs.com/games/tidebreaker/cover.webp',
  });
  assert.equal(content.width, posterWidth);
  assert.equal(content.height, posterHeight);
  assert.equal(posterWidth / posterHeight, 0.75);
  assert.equal(content.qrText, url);
  assert.equal(content.host, 'game.loohcs.com');
  assert.equal(content.brand, 'OpenGame');
  assert.equal(content.path, '/play/tidebreaker');
  const withCover = posterPlan(content, { coverLoaded: true });
  assert.equal(withCover.cover, content.cover);
  assert.equal(withCover.hero, '');
  assert.equal(withCover.title, '破潮者');
  assert.equal(withCover.description, '守住这道浪。');
  const matrix = qrMatrix(withCover.qrText);
  assert.equal(matrix.length, matrix[0].length);
  assert.equal(matrix[0][0], true);

  const plain = posterPlan(posterContent({ title: '破潮者', text: '守住这道浪。', url, image: '' }), { coverLoaded: false });
  assert.equal(plain.cover, '');
  assert.equal(plain.hero, '破潮者');
  assert.equal(plain.qrText, url);
  assert.equal(plain.brand, 'OpenGame');
  assert.equal(plain.hint, '扫码玩游戏');
  assert.equal(plain.note, '也可以动手复刻，做一款自己的游戏');
  assert.equal(content.fallbackHint, '打开链接玩游戏');
});

test('a missing cover still paints title, QR, and branding, and secrets stay off the picture', () => {
  const content = posterContent({
    title: '破潮者',
    text: '守住这道浪。',
    url,
    image: '/games/tidebreaker/cover.webp',
  });
  const painted = recorder();
  paintPoster(painted.ctx, content, null);
  const words = painted.ops.filter(op => op.op === 'fillText').map(op => op.text);
  assert.ok(words.includes('破潮者'));
  assert.ok(words.includes('守住这道浪。'));
  assert.ok(words.includes('扫码玩游戏'));
  assert.ok(words.includes('也可以动手复刻，做一款自己的游戏'));
  assert.ok(words.includes('OpenGame'));
  assert.ok(words.includes('game.loohcs.com'));
  assert.equal(words.includes(url), false);
  assert.equal(painted.ops.some(op => op.op === 'drawImage'), false);
  assert.ok(painted.ops.filter(op => op.op === 'fillRect' && op.fillStyle === '#121212').length > 20);

  const covered = recorder();
  paintPoster(covered.ctx, content, { width: 640, height: 400 });
  assert.equal(covered.ops.some(op => op.op === 'drawImage'), true);

  const secret = posterContent({
    title: 'sk-abcdefghijklmnopqrstuvwxyz',
    text: 'OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz',
    url,
    image: 'data:image/png;base64,abc',
  });
  assert.equal(secret.title, '小游戏');
  assert.equal(secret.description, '');
  assert.equal(secret.cover, '');
  assert.equal(secret.qrText, url);
  const hidden = recorder();
  paintPoster(hidden.ctx, secret, null);
  const hiddenWords = hidden.ops.filter(op => op.op === 'fillText').map(op => op.text).join('\n');
  assert.equal(hiddenWords.includes('sk-'), false);
  assert.equal(hiddenWords.includes('OPENAI'), false);
  assert.match(hiddenWords, /小游戏/);
  assert.match(hiddenWords, /OpenGame/);
  assert.match(hiddenWords, /也可以动手复刻，做一款自己的游戏/);

  const layout = posterLayout();
  const noteBottom = layout.copy.note + layout.copy.noteMaxLines * layout.copy.noteLine;
  assert.ok(layout.copy.x >= layout.qr.x + layout.qr.size);
  assert.ok(layout.copy.x + layout.copy.width <= posterWidth - layout.padding);
  assert.ok(layout.copy.hint > layout.qr.y);
  assert.ok(layout.copy.note >= layout.copy.hint + layout.copy.hintSize);
  assert.ok(layout.copy.brand >= noteBottom);
  assert.ok(layout.copy.host > layout.copy.brand);
  assert.ok(layout.copy.path > layout.copy.host);
  assert.ok(layout.qr.y + layout.qr.size <= posterHeight - layout.padding);
  assert.ok(layout.copy.path + layout.copy.pathSize <= posterHeight - 48);
  assert.ok(layout.description.y + layout.description.maxLines * layout.description.line <= layout.qr.y);

  const tooLong = recorder();
  paintPoster(tooLong.ctx, posterContent({ title: '破潮者', text: '守住这道浪。', url: `https://game.loohcs.com/${'a'.repeat(300)}` }), null);
  const fallback = tooLong.ops.filter(op => op.op === 'fillText').map(op => op.text);
  assert.ok(fallback.includes('打开链接玩游戏'));
  assert.ok(fallback.includes('也可以动手复刻，做一款自己的游戏'));
  assert.equal(fallback.includes('扫码玩游戏'), false);
});

test('saving a poster tells the truth about the photo album', () => {
  const wechat = albumSavePlan({
    userAgent: 'Mozilla/5.0 (iPhone) MicroMessenger/8.0',
    canShareImage: true,
    imageUrl: 'https://game.loohcs.com/posters/abcdefghijklmnopqrstuv.png',
  });
  assert.equal(wechat.mode, 'wechat-long-press');
  assert.equal(wechat.claimsAlbum, false);
  assert.equal(wechat.usesDownload, false);
  assert.match(wechat.status, /长按海报/);
  assert.match(wechat.status, /保存图片/);
  assert.match(wechat.status, /相册/);

  const iphone = albumSavePlan({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
    canShareImage: true,
    imageUrl: 'https://game.loohcs.com/posters/abcdefghijklmnopqrstuv.png',
  });
  assert.equal(iphone.mode, 'ios-share-sheet');
  assert.equal(iphone.claimsAlbum, false);
  assert.match(iphone.status, /存储图像/);
  assert.match(iphone.status, /相册/);

  const desktop = albumSavePlan({
    userAgent: 'Mozilla/5.0 Chrome/120.0.0.0',
    canShareImage: true,
    imageUrl: 'https://game.loohcs.com/posters/abcdefghijklmnopqrstuv.png',
  });
  assert.equal(desktop.mode, 'download');
  assert.equal(desktop.claimsAlbum, false);
  assert.equal(desktop.usesDownload, true);
  assert.match(desktop.status, /还没有放进相册/);
});

test('the share sheet saves and shares the poster image', async () => {
  const ui = await readFile(new URL('./site/share-ui.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('./site/site.css', import.meta.url), 'utf8');
  assert.match(ui, /保存海报/);
  assert.match(ui, /分享海报/);
  assert.match(ui, /复制链接/);
  assert.match(ui, /files:\s*\[file\]/);
  assert.match(ui, /image\/png/);
  assert.match(ui, /\/api\/posters/);
  assert.match(ui, /albumSavePlan/);
  assert.match(ui, /image\.src = imageUrl/);
  assert.match(css, /-webkit-touch-callout:\s*default/);
  assert.doesNotMatch(ui, /已保存到相册|已放入相册/);
  assert.doesNotMatch(ui, /image\.src = URL\.createObjectURL/);
  assert.doesNotMatch(ui, /weixin:|wx-open-launch|openTag/i);
});
