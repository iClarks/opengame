/**
 * Byte-mode QR symbols for public share links.
 * Error correction is level M. Versions 1–10 cover the site URLs.
 * Black modules on white are part of the symbol, not the page theme.
 */

const alignment = {
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};

/** count, data codewords, ecc codewords. Groups with a longer block are listed second. */
const blocks = {
  1: [[1, 16, 10]],
  2: [[1, 28, 16]],
  3: [[1, 44, 26]],
  4: [[2, 32, 18]],
  5: [[2, 43, 24]],
  6: [[4, 27, 16]],
  7: [[4, 31, 18]],
  8: [[2, 38, 22], [2, 39, 22]],
  9: [[3, 36, 22], [2, 37, 22]],
  10: [[4, 43, 26], [1, 44, 26]],
};

const remainderBits = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];
const versionInfo = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

const exp = new Uint8Array(512);
const log = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    exp[i] = value;
    log[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) exp[i] = exp[i - 255];
}

function gfMul(left, right) {
  if (left === 0 || right === 0) return 0;
  return exp[log[left] + log[right]];
}

function rsGenerator(count) {
  let poly = [1];
  for (let i = 0; i < count; i += 1) {
    const next = Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= gfMul(poly[j], exp[i]);
      next[j + 1] ^= poly[j];
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, count) {
  const gen = rsGenerator(count);
  const ecc = gen.length - 1;
  const msg = data.concat(Array(ecc).fill(0));
  for (let i = 0; i < data.length; i += 1) {
    const factor = msg[i];
    if (!factor) continue;
    for (let j = 0; j < gen.length; j += 1) msg[i + j] ^= gfMul(gen[ecc - j], factor);
  }
  return msg.slice(data.length);
}

export function formatBits(mask) {
  const data = mask & 7;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
}

function dataCapacity(version) {
  return blocks[version].reduce((sum, group) => sum + group[0] * group[1], 0);
}

function byteCapacity(version) {
  const header = version <= 9 ? 12 : 20;
  return Math.floor((dataCapacity(version) * 8 - header) / 8);
}

function chooseVersion(length) {
  for (let version = 1; version <= 10; version += 1) {
    if (length <= byteCapacity(version)) return version;
  }
  return 0;
}

function pushBits(bits, value, length) {
  for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
}

function codewords(text, version) {
  const data = new TextEncoder().encode(text);
  const capacity = dataCapacity(version);
  const bits = [];
  pushBits(bits, 0b0100, 4);
  pushBits(bits, data.length, version <= 9 ? 8 : 16);
  for (const byte of data) pushBits(bits, byte, 8);
  const terminator = Math.min(4, capacity * 8 - bits.length);
  for (let i = 0; i < terminator; i += 1) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let bit = 0; bit < 8; bit += 1) byte = (byte << 1) | bits[i + bit];
    bytes.push(byte);
  }
  for (let pad = 0; bytes.length < capacity; pad += 1) bytes.push(pad % 2 === 0 ? 0xec : 0x11);
  const groups = [];
  let offset = 0;
  for (const [count, dataLen, eccLen] of blocks[version]) {
    for (let index = 0; index < count; index += 1) {
      const chunk = bytes.slice(offset, offset + dataLen);
      offset += dataLen;
      groups.push({ data: chunk, ecc: rsRemainder(chunk, eccLen) });
    }
  }
  const out = [];
  const maxData = Math.max(...groups.map(group => group.data.length));
  for (let i = 0; i < maxData; i += 1) {
    for (const group of groups) if (i < group.data.length) out.push(group.data[i]);
  }
  const eccLen = groups[0].ecc.length;
  for (let i = 0; i < eccLen; i += 1) {
    for (const group of groups) out.push(group.ecc[i]);
  }
  const stream = [];
  for (const byte of out) pushBits(stream, byte, 8);
  for (let i = 0; i < remainderBits[version]; i += 1) stream.push(0);
  return stream;
}

function maskOf(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function blank(size) {
  return {
    modules: Array.from({ length: size }, () => Array(size).fill(false)),
    reserved: Array.from({ length: size }, () => Array(size).fill(false)),
  };
}

function paint(board, x, y, dark) {
  board.modules[y][x] = dark;
  board.reserved[y][x] = true;
}

function drawFinder(board, x0, y0) {
  for (let y = -1; y <= 7; y += 1) {
    for (let x = -1; x <= 7; x += 1) {
      const xx = x0 + x;
      const yy = y0 + y;
      if (xx < 0 || yy < 0 || xx >= board.modules.length || yy >= board.modules.length) continue;
      const inside = x >= 0 && x <= 6 && y >= 0 && y <= 6;
      const edge = x === 0 || x === 6 || y === 0 || y === 6;
      const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
      paint(board, xx, yy, inside && (edge || core));
    }
  }
}

function drawAlignment(board, cx, cy) {
  for (let y = -2; y <= 2; y += 1) {
    for (let x = -2; x <= 2; x += 1) {
      const edge = Math.max(Math.abs(x), Math.abs(y)) === 2;
      paint(board, cx + x, cy + y, edge || (x === 0 && y === 0));
    }
  }
}

function functionPattern(version) {
  const size = 21 + (version - 1) * 4;
  const board = blank(size);
  drawFinder(board, 0, 0);
  drawFinder(board, size - 7, 0);
  drawFinder(board, 0, size - 7);
  for (let i = 0; i < size; i += 1) {
    if (!board.reserved[6][i]) paint(board, i, 6, i % 2 === 0);
    if (!board.reserved[i][6]) paint(board, 6, i, i % 2 === 0);
  }
  const centers = alignment[version] || [];
  for (let row = 0; row < centers.length; row += 1) {
    for (let column = 0; column < centers.length; column += 1) {
      const onFinder = (row === 0 && column === 0)
        || (row === 0 && column === centers.length - 1)
        || (row === centers.length - 1 && column === 0);
      if (onFinder) continue;
      drawAlignment(board, centers[column], centers[row]);
    }
  }
  paint(board, 8, size - 8, true);
  reserveFormat(board);
  if (version >= 7) drawVersion(board, version);
  return board;
}

function reserveFormat(board) {
  const size = board.modules.length;
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      board.reserved[i][8] = true;
      board.reserved[8][i] = true;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    board.reserved[8][size - 1 - i] = true;
    board.reserved[size - 1 - i][8] = true;
  }
}

function drawVersion(board, version) {
  const size = board.modules.length;
  const bits = versionInfo[version];
  for (let i = 0; i < 18; i += 1) {
    const bit = ((bits >>> i) & 1) === 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    paint(board, a, b, bit);
    paint(board, b, a, bit);
  }
}

function drawFormat(board, mask) {
  const size = board.modules.length;
  const bits = formatBits(mask);
  const bit = index => ((bits >>> index) & 1) === 1;
  for (let i = 0; i <= 5; i += 1) paint(board, 8, i, bit(i));
  paint(board, 8, 7, bit(6));
  paint(board, 8, 8, bit(7));
  paint(board, 7, 8, bit(8));
  for (let i = 9; i < 15; i += 1) paint(board, 14 - i, 8, bit(i));
  for (let i = 0; i < 8; i += 1) paint(board, size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i += 1) paint(board, 8, size - 15 + i, bit(i));
  paint(board, 8, size - 8, true);
}

function placeData(board, bits, mask) {
  const size = board.modules.length;
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!board.reserved[y][x] && index < bits.length) {
          const dark = bits[index] === 1;
          board.modules[y][x] = maskOf(mask, x, y) ? !dark : dark;
          index += 1;
        }
      }
    }
  }
}

function penalty(modules) {
  const size = modules.length;
  let score = 0;
  const runScore = line => {
    let run = 1;
    for (let i = 1; i < line.length; i += 1) {
      if (line[i] === line[i - 1]) run += 1;
      else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    if (run >= 5) score += run - 2;
  };
  for (let y = 0; y < size; y += 1) runScore(modules[y]);
  for (let x = 0; x < size; x += 1) runScore(modules.map(row => row[x]));
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const value = modules[y][x];
      if (value === modules[y][x + 1] && value === modules[y + 1][x] && value === modules[y + 1][x + 1]) score += 3;
    }
  }
  const finder = [true, false, true, true, true, false, true];
  const hits = line => {
    for (let i = 0; i <= line.length - 7; i += 1) {
      let match = true;
      for (let j = 0; j < 7; j += 1) if (line[i + j] !== finder[j]) match = false;
      if (!match) continue;
      const before = i >= 4 && line.slice(i - 4, i).every(cell => cell === false);
      const after = i + 11 <= line.length && line.slice(i + 7, i + 11).every(cell => cell === false);
      if (before || after) score += 40;
    }
  };
  for (let y = 0; y < size; y += 1) hits(modules[y]);
  for (let x = 0; x < size; x += 1) hits(modules.map(row => row[x]));
  let dark = 0;
  for (const row of modules) for (const cell of row) if (cell) dark += 1;
  score += Math.floor(Math.abs(dark * 100 / (size * size) - 50) / 5) * 10;
  return score;
}

export function qrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text));
  const version = chooseVersion(bytes.length);
  if (!version) {
    const error = new Error('qr-too-long');
    error.code = 'qr-too-long';
    throw error;
  }
  const bits = codewords(String(text), version);
  let best = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const board = functionPattern(version);
    placeData(board, bits, mask);
    drawFormat(board, mask);
    const score = penalty(board.modules);
    if (score < bestScore) {
      best = board.modules;
      bestScore = score;
    }
  }
  return best;
}

export function qrSvg(text) {
  const modules = qrMatrix(text);
  const quiet = 4;
  const size = modules.length;
  const dim = size + quiet * 2;
  const rects = [`<rect width="${dim}" height="${dim}" fill="#ffffff"/>`];
  for (let y = 0; y < size; y += 1) {
    let x = 0;
    while (x < size) {
      if (!modules[y][x]) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < size && modules[y][x]) x += 1;
      rects.push(`<rect x="${start + quiet}" y="${y + quiet}" width="${x - start}" height="1" fill="#000000"/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" role="img" aria-label="二维码">${rects.join('')}</svg>`;
}
