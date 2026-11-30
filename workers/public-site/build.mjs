import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile, cp, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { bundleOrigin } from './constants.mjs';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const lfsHeader = 'version https://git-lfs.github.com/spec/v1';
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/;
const designFiles = [
  'ui.css', 'tokens.css', 'fonts.css', 'base.css', 'controls.css', 'material.css', 'theme.js',
  'brand/favicon.svg',
  'fonts/AlbertSans-VariableFont_wght.ttf',
  'fonts/IBMPlexMono-Regular.ttf',
  'fonts/instrument-serif-latin-400-normal.woff2',
  'fonts/instrument-serif-latin-400-italic.woff2',
  'fonts/Albert-Sans-OFL.txt',
  'fonts/IBM-Plex-Mono-OFL.txt',
  'fonts/Instrument-Serif-OFL.txt',
  'fonts/NOTICES.txt',
];

export function isLfsPointer(bytes) {
  return bytes.subarray(0, lfsHeader.length).toString() === lfsHeader;
}

function safeEntry(entry) {
  if (typeof entry !== 'string' || !entry || entry.includes('\0')) return 'index.html';
  const parts = entry.split(/[/\\]/).filter(part => part && part !== '.');
  if (!parts.length || parts.some(part => part === '..') || !parts.at(-1).endsWith('.html')) return 'index.html';
  return parts.join('/');
}

async function sourceCommit(root) {
  try {
    const { stdout } = await run('git', ['rev-parse', 'HEAD'], { cwd: root });
    return stdout.trim();
  } catch {
    return null;
  }
}

async function walkFiles(directory, prefix = '') {
  const files = [];
  for (const name of await readdir(directory)) {
    if (name.startsWith('.')) continue;
    const relative = prefix ? `${prefix}/${name}` : name;
    const full = path.join(directory, name);
    const info = await stat(full);
    if (info.isDirectory()) {
      if (!prefix && /^(publish|trailer)$/i.test(name)) continue;
      files.push(...await walkFiles(full, relative));
    } else if (info.isFile()) files.push({ relative, full, size: info.size });
  }
  return files;
}

async function readGames(gamesRoot) {
  const hosted = JSON.parse(await readFile(path.join(gamesRoot, '..', 'game-downloads.json'), 'utf8'));
  if (hosted.schemaVersion !== 1 || !hosted.games) throw new Error('Invalid templates/game-downloads.json');
  const ids = (await readdir(gamesRoot)).filter(id => !id.startsWith('.')).sort();
  const games = [];
  for (const id of ids) {
    if (!idPattern.test(id)) throw new Error(`Invalid game id: ${id}`);
    const directory = path.join(gamesRoot, id);
    if (!(await stat(directory)).isDirectory()) throw new Error(`Expected a game directory: ${id}`);
    const cardBytes = await readFile(path.join(directory, 'game.json'));
    if (isLfsPointer(cardBytes)) throw new Error(`Missing LFS bytes: templates/games/${id}/game.json`);
    const card = JSON.parse(cardBytes.toString('utf8'));
    if (card?.id !== id) throw new Error(`game.json id does not match directory: ${id}`);
    let hasIndex = false;
    try { hasIndex = (await stat(path.join(directory, 'index.html'))).isFile(); } catch { hasIndex = false; }
    const lock = hosted.games[id];
    const mode = hasIndex ? 'static' : 'bundle';
    if (mode === 'static' && lock) throw new Error(`In-repo game is also listed in game-downloads.json: ${id}`);
    if (mode === 'bundle' && !lock) throw new Error(`Card-only game is missing from game-downloads.json: ${id}`);
    const zh = card.i18n?.['zh-CN'];
    games.push({
      id,
      title: String(card.title || id),
      description: String(card.description || ''),
      genre: String(card.genre || 'other'),
      style: String(card.style || ''),
      setting: String(card.setting || ''),
      orientation: String(card.orientation || ''),
      controls: String(card.controls || ''),
      entry: safeEntry(card.entry),
      i18n: zh ? {
        'zh-CN': {
          title: String(zh.title || ''),
          description: String(zh.description || ''),
          controls: String(zh.controls || ''),
        },
      } : undefined,
      coverFile: typeof card.cover === 'string' && !/^(?:[a-z]+:|\/)/i.test(card.cover) ? card.cover : '',
      mode,
      sha256: lock?.sha256,
      bytes: lock?.bytes,
      directory,
    });
  }
  return games;
}

async function designSystemRoot(root) {
  try {
    await stat(path.join(root, 'packages/design-system/ui.css'));
    return root;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return repoRoot;
  }
}

async function copyDesignSystem(root, outDir) {
  const sourceRoot = await designSystemRoot(root);
  for (const file of designFiles) {
    const source = path.join(sourceRoot, 'packages/design-system', file);
    const target = path.join(outDir, 'design-system', file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(source, target);
  }
}

async function copySiteFiles(outDir) {
  const site = path.join(here, 'site');
  for (const name of await readdir(site)) {
    const source = path.join(site, name);
    if (!(await stat(source)).isFile()) continue;
    await copyFile(source, path.join(outDir, name));
  }
  for (const name of ['unzip.mjs', 'zip-store.mjs', 'preview.mjs', 'drafts.mjs', 'model-proxy.mjs', 'models.mjs', 'agent.mjs', 'share.mjs', 'qr.mjs', 'poster.mjs']) {
    await copyFile(path.join(here, name), path.join(outDir, name));
  }
}

export async function buildPublicSite({ root = repoRoot, outDir = path.join(repoRoot, 'dist/cloudflare') } = {}) {
  const games = await readGames(path.join(root, 'templates/games'));
  const staging = await mkdtemp(path.join(tmpdir(), 'opengame-public-'));
  try {
    await mkdir(staging, { recursive: true });
    await copyDesignSystem(root, staging);
    await copySiteFiles(staging);
    const catalogGames = [];
    let files = 0;
    let bytes = 0;
    let skippedLfs = 0;
    for (const game of games) {
      let gameSkipped = 0;
      const coverName = game.coverFile ? path.basename(game.coverFile) : '';
      let cover = '';
      const copiedNames = [];
      if (game.mode === 'static') {
        const target = path.join(staging, 'games', game.id);
        await mkdir(target, { recursive: true });
        const entries = await walkFiles(game.directory);
        if (!entries.some(entry => entry.relative === 'index.html')) {
          throw new Error(`Static game is missing index.html: ${game.id}`);
        }
        for (const entry of entries) {
          const data = await readFile(entry.full);
          if (isLfsPointer(data)) {
            if (entry.relative === 'index.html' || entry.relative === game.entry) {
              throw new Error(`Missing LFS bytes: templates/games/${game.id}/${entry.relative}. Run git lfs pull --include="templates/games/${game.id}/**" --exclude="" before building.`);
            }
            skippedLfs += 1;
            gameSkipped += 1;
            continue;
          }
          if (entry.size > 25 * 1024 * 1024) {
            throw new Error(`Static file exceeds the 25 MiB Workers asset limit: ${game.id}/${entry.relative}`);
          }
          const destination = path.join(target, entry.relative);
          await mkdir(path.dirname(destination), { recursive: true });
          await writeFile(destination, data);
          copiedNames.push(entry.relative);
          files += 1;
          bytes += data.byteLength;
        }
        if (game.coverFile) {
          const relative = game.coverFile.split(/[/\\]/).join('/');
          try {
            await stat(path.join(target, relative));
            cover = `/games/${game.id}/${relative}`;
          } catch { cover = ''; }
        }
      } else if (coverName) {
        const source = path.join(game.directory, game.coverFile);
        const data = await readFile(source);
        if (isLfsPointer(data)) throw new Error(`Cover is an LFS pointer: ${game.id}/${game.coverFile}`);
        const extension = path.extname(coverName) || '.webp';
        cover = `/covers/${game.id}${extension}`;
        const destination = path.join(staging, cover);
        await mkdir(path.dirname(destination), { recursive: true });
        await writeFile(destination, data);
        files += 1;
        bytes += data.byteLength;
      }
      catalogGames.push({
        id: game.id,
        title: game.title,
        description: game.description,
        genre: game.genre,
        style: game.style,
        setting: game.setting,
        orientation: game.orientation,
        controls: game.controls,
        entry: game.entry,
        ...(game.i18n ? { i18n: game.i18n } : {}),
        cover,
        mode: game.mode,
        ...(gameSkipped ? { skippedLfs: gameSkipped } : {}),
        ...(game.mode === 'static' ? { files: copiedNames.sort() } : { sha256: game.sha256, bytes: game.bytes }),
      });
    }
    const catalog = {
      schemaVersion: 1,
      product: 'OpenGame',
      commit: await sourceCommit(root),
      bundleOrigin,
      games: catalogGames.sort((a, b) => Number(b.mode === 'static') - Number(a.mode === 'static') || a.title.localeCompare(b.title)),
    };
    await writeFile(path.join(staging, 'catalog.json'), JSON.stringify(catalog));
    const noCache = [
      '/sw.js', '/site.js', '/studio.js', '/assistant.js', '/share-ui.js', '/share-player.js',
      '/unzip.mjs', '/zip-store.mjs', '/preview.mjs', '/drafts.mjs', '/share.mjs', '/qr.mjs', '/poster.mjs',
      '/model-proxy.mjs', '/models.mjs', '/agent.mjs',
      '/catalog.json', '/player.html', '/remix.html', '/share.html', '/index.html',
    ];
    await writeFile(path.join(staging, '_headers'), noCache.flatMap(file => [file, '  Cache-Control: no-cache']).concat('').join('\n'));
    await rm(outDir, { recursive: true, force: true });
    await mkdir(path.dirname(outDir), { recursive: true });
    try {
      await rename(staging, outDir);
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
      await cp(staging, outDir, { recursive: true });
      await rm(staging, { recursive: true, force: true });
    }
    return {
      outDir,
      games: catalog.games.length,
      staticGames: catalog.games.filter(game => game.mode === 'static').length,
      bundleGames: catalog.games.filter(game => game.mode === 'bundle').length,
      copiedFiles: files,
      copiedBytes: bytes,
      skippedLfs,
      commit: catalog.commit,
    };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const summary = await buildPublicSite();
  console.log(JSON.stringify(summary, null, 2));
}
