import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { qrMatrix } from './qr.mjs';
import { paintPoster, posterContent, posterHeight, posterPlan, posterWidth } from './poster.mjs';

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
  assert.ok(words.includes('扫码玩'));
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
});

test('the share sheet saves and shares the poster image', async () => {
  const ui = await readFile(new URL('./site/share-ui.js', import.meta.url), 'utf8');
  assert.match(ui, /保存海报/);
  assert.match(ui, /分享海报/);
  assert.match(ui, /files:\s*\[file\]/);
  assert.match(ui, /image\/png/);
  assert.match(ui, /长按海报/);
  assert.match(ui, /paintPoster/);
  assert.doesNotMatch(ui, /weixin:|wx-open-launch|openTag/i);
});
