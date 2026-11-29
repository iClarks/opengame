const zip64Sentinel = 0xffffffff;

function viewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function findEndOfCentralDirectory(bytes) {
  const view = viewOf(bytes);
  const start = Math.max(0, bytes.length - (22 + 65535));
  for (let offset = bytes.length - 22; offset >= start; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) return offset;
  }
  return -1;
}

/** Reject zip-slip and absolute names. A trailing directory entry returns null. */
export function safeZipPath(name) {
  if (typeof name !== 'string' || name.includes('\0') || name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name)) {
    throw new Error(`Unsafe archive path: ${name}`);
  }
  if (name.endsWith('/') || name.endsWith('\\')) return null;
  const parts = name.split(/[/\\]/).filter(part => part && part !== '.');
  if (parts.length === 0) return null;
  if (parts.some(part => part === '..')) throw new Error(`Unsafe archive path: ${name}`);
  return parts.join('/');
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Read a stored or deflated zip into memory. Sizes come from the central directory,
 * so data-descriptor local headers still resolve. Zip64 is rejected.
 */
export async function unzip(input, { maxFiles = 5000, maxUncompressedBytes = 512 * 1024 * 1024, maxFileBytes = 256 * 1024 * 1024 } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = viewOf(bytes);
  const end = findEndOfCentralDirectory(bytes);
  if (end < 0) throw new Error('Not a zip archive');
  const entryCount = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  const directoryOffset = view.getUint32(end + 16, true);
  if (entryCount === 0xffff || directorySize === zip64Sentinel || directoryOffset === zip64Sentinel) {
    throw new Error('Zip64 archives are not supported');
  }
  if (directoryOffset + directorySize > bytes.length) throw new Error('Truncated zip directory');

  const files = [];
  const seen = new Set();
  let offset = directoryOffset;
  let uncompressed = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error('Invalid zip directory entry');
    }
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    if ([compressedSize, uncompressedSize, localOffset].includes(zip64Sentinel)) {
      throw new Error('Zip64 archives are not supported');
    }
    const nameStart = offset + 46;
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength));
    offset = nameStart + nameLength + extraLength + commentLength;
    if (flags & 0x1) throw new Error(`Encrypted archive entry: ${name}`);
    const relative = safeZipPath(name);
    if (!relative) continue;
    if (seen.has(relative)) throw new Error(`Duplicate archive path: ${relative}`);
    seen.add(relative);
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid local header: ${relative}`);
    }
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) throw new Error(`Truncated archive entry: ${relative}`);
    if (uncompressedSize > maxFileBytes) throw new Error(`Archive entry is too large: ${relative}`);
    uncompressed += uncompressedSize;
    if (files.length >= maxFiles || uncompressed > maxUncompressedBytes) {
      throw new Error('Archive exceeds the playable size limit');
    }
    const compressed = bytes.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) data = compressed;
    else if (method === 8) data = await inflateRaw(compressed);
    else throw new Error(`Unsupported compression method ${method} for ${relative}`);
    if (data.byteLength !== uncompressedSize) throw new Error(`Uncompressed size mismatch: ${relative}`);
    files.push({ name: relative, data });
  }
  return files;
}
