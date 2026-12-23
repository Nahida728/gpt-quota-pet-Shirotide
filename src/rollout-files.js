const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");

const BLOCK = 64 * 1024;
const MAX_DECODED = 16 * 1024 ** 3;

// Compression and archive moves are storage changes, not new conversations.
function rolloutFileIdentity(file) {
  return path.basename(file?.path || file?.relativePath || "").toLowerCase().replace(/\.zst$/, "");
}

function persistedRolloutId(file) {
  return crypto.createHash("sha256").update(rolloutFileIdentity(file)).digest("hex");
}

// Keep failed files out of the hot scan loop without recording a false EOF.
// A replaced file immediately becomes eligible, even during the cooldown.
class ScanBackoff {
  constructor() { this.until = new Map(); }
  defer(file, now, delay = 300000) {
    this.until.set(file.path, { size: file.size, mtimeMs: file.mtimeMs, retry: now + delay });
    if (this.until.size > 1000) this.until.delete(this.until.keys().next().value);
  }
  blocked(file, now) {
    const entry = this.until.get(file.path);
    if (!entry) return false;
    if (entry.size === file.size && entry.mtimeMs === file.mtimeMs && now < entry.retry) return true;
    this.until.delete(file.path);
    return false;
  }
}

function preferCopy(a, b) {
  if (a.compressed !== b.compressed) return a.compressed ? b : a;
  if (a.size !== b.size) return a.size > b.size ? a : b;
  if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs > b.mtimeMs ? a : b;
  return a.path.localeCompare(b.path) < 0 ? a : b;
}

async function listRolloutFiles(roots, now = 0, lookbackMs = null) {
  const files = new Map();
  const live = Number.isFinite(lookbackMs);
  async function visit(directory, archived) {
    let entries;
    try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) { await visit(filePath, archived); continue; }
      if (!entry.isFile() || !/\.jsonl(?:\.zst)?$/i.test(entry.name)) continue;
      const compressed = /\.zst$/i.test(entry.name);
      if (live && compressed) continue;
      let stat;
      try { stat = await fs.promises.stat(filePath); }
      catch (error) { if (error.code === "ENOENT") continue; throw error; }
      if (live && now - stat.mtimeMs > lookbackMs) continue;
      const file = { path: filePath, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs), archived, compressed };
      const key = rolloutFileIdentity(file);
      files.set(key, files.has(key) ? preferCopy(files.get(key), file) : file);
    }
  }
  for (const root of roots) await visit(root, path.basename(root).toLowerCase() === "archived_sessions");
  return [...files.values()].sort((a, b) => rolloutFileIdentity(a).localeCompare(rolloutFileIdentity(b)));
}

async function* decodedBlocks(file, start = 0) {
  if (!file.size || (!file.compressed && start >= file.size)) return;
  const source = fs.createReadStream(file.path, { start, end: file.size - 1, highWaterMark: BLOCK });
  let stream = source;
  try {
    if (file.compressed) {
      const windowLimit = zlib.constants.ZSTD_d_windowLogMax;
      stream = zlib.createZstdDecompress({ chunkSize: BLOCK, params: windowLimit == null ? {} : { [windowLimit]: 27 } });
      source.on("error", error => stream.destroy(error));
      source.pipe(stream);
    }
    let decoded = 0;
    for await (const block of stream) {
      decoded += block.length;
      if (file.compressed && decoded > MAX_DECODED) throw new Error("ROLLOUT_TOO_LARGE");
      yield block;
    }
    if (source.bytesRead !== file.size - start) throw new Error("ROLLOUT_CHANGED");
  } finally {
    stream.destroy();
    source.destroy();
  }
}

// Keep one decompressor warm between bounded passes. After a restart, replay
// only the decoded prefix (charged against the same budget) without counting it.
class RolloutInput {
  async close() {
    const prior = this.current;
    this.current = null;
    await prior?.blocks.return();
  }

  async consume(file, offset, budget, accept) {
    if (!file.compressed) {
      const handle = await fs.promises.open(file.path, "r");
      let read = 0;
      try {
        const buffer = Buffer.allocUnsafe(Math.min(BLOCK, budget));
        while (read < budget && offset < file.size) {
          const size = Math.min(buffer.length, budget - read, file.size - offset);
          const { bytesRead } = await handle.read(buffer, 0, size, offset);
          if (!bytesRead) throw new Error("ROLLOUT_CHANGED");
          accept(buffer.subarray(0, bytesRead));
          read += bytesRead;
          offset += bytesRead;
        }
      } finally { await handle.close(); }
      return { bytesRead: read, offset, eof: offset === file.size };
    }

    const key = file.path + "|" + file.size + "|" + file.mtimeMs;
    if (this.current?.key !== key || this.current.position > offset) {
      await this.close();
      this.current = { key, path: file.path, blocks: decodedBlocks(file), position: 0, buffer: null };
    }
    const cursor = this.current;
    let bytesRead = 0;
    try {
      while (bytesRead < budget) {
        if (!cursor.buffer?.length) {
          const next = await cursor.blocks.next();
          if (next.done) {
            this.current = null;
            if (cursor.position < offset) throw new Error("ROLLOUT_TRUNCATED");
            return { bytesRead, offset, eof: true };
          }
          cursor.buffer = next.value;
        }
        const size = Math.min(cursor.buffer.length, budget - bytesRead);
        const skip = Math.min(size, offset - cursor.position);
        if (skip < size) {
          accept(cursor.buffer.subarray(skip, size));
          offset += size - skip;
        }
        cursor.buffer = cursor.buffer.subarray(size);
        cursor.position += size;
        bytesRead += size;
      }
      return { bytesRead, offset, eof: false };
    } catch (error) { await this.close(); throw error; }
  }
}

module.exports = { rolloutFileIdentity, persistedRolloutId, listRolloutFiles, decodedBlocks, RolloutInput, ScanBackoff };
