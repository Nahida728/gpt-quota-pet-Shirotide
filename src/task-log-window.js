const fs = require("node:fs/promises");

const INITIAL_BYTES = 256 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const ACTIVE_BUDGET = 64 * CHUNK_BYTES;
const TERMINAL_BUDGET = 8 * CHUNK_BYTES;
const MAX_LINE = 4 * CHUNK_BYTES;

async function readBlock(handle, offset, size) {
  const bytes = Buffer.allocUnsafe(size);
  const read = await handle.read(bytes, 0, size, offset);
  if (read.bytesRead !== size) throw Object.assign(new Error("Rollout changed"), { code: "EBUSY" });
  return bytes;
}

// Commit only complete lines. If the writer pauses midway, resume at the byte
// offset, not a decoded string: a chunk boundary can split a UTF-8 sequence.
async function append(handle, file, previous, compact) {
  const lines = previous.lines.slice();
  let offset = previous.resumeAt;
  let carry = Buffer.alloc(0), skipping = Boolean(previous.skipping);
  while (offset < file.size) {
    const block = await readBlock(handle, offset, Math.min(CHUNK_BYTES, file.size - offset));
    offset += block.length;
    let data = carry.length ? Buffer.concat([carry, block]) : block;
    if (skipping) {
      const end = data.indexOf(10);
      if (end < 0) continue;
      data = data.subarray(end + 1);
      skipping = false;
    }
    const cut = data.lastIndexOf(10) + 1;
    if (cut) lines.push(...compact(data.toString("utf8", 0, cut).split("\n")));
    carry = data.subarray(cut);
    if (carry.length > MAX_LINE) { carry = Buffer.alloc(0); skipping = true; }
  }
  if (carry.length) {
    try {
      const last = carry.toString("utf8");
      JSON.parse(last);
      lines.push(...compact([last]));
      carry = Buffer.alloc(0);
    } catch {}
  }
  return { ...previous, lines, skipping, resumeAt: offset - carry.length,
    bytesRead: file.size - previous.resumeAt };
}

// Scan backwards in disjoint blocks. A persisted-in-memory cursor allows a
// single active turn to exceed the per-pass budget, without retaining raw text.
async function readLogWindow(file, budget, observedTurnId, cached, hooks) {
  const { compact, inspect, head, settings } = hooks;
  const handle = await fs.open(file.path, "r");
  try {
    let tail = null;
    if (cached && file.size >= cached.size &&
        (file.size > cached.size || file.mtimeMs === cached.mtimeMs) &&
        file.size - cached.window.resumeAt <= Math.min(budget, ACTIVE_BUDGET)) {
      tail = file.size === cached.size ? { ...cached.window, bytesRead: 0 }
        : await append(handle, file, cached.window, compact);
      if (!tail.before || inspect(tail.lines, observedTurnId).complete) {
        if (tail.before) { tail.before = 0; tail.partial = Boolean(tail.trimmed); }
        return tail;
      }
    }

    let offset = tail?.before ?? file.size;
    let bytesRead = tail?.bytesRead ?? 0;
    let lines = tail?.lines || [];
    let resumeAt = tail?.resumeAt ?? file.size;
    let fringe = Buffer.alloc(0), skip = Boolean(tail?.skipPrefix);
    let limit = Math.min(budget, ACTIVE_BUDGET);
    let state = inspect(lines, observedTurnId);
    const firstPass = !tail;
    let firstBlock = true;
    while (offset && bytesRead < limit) {
      const size = Math.min(offset, firstBlock ? INITIAL_BYTES : CHUNK_BYTES, limit - bytesRead);
      offset -= size;
      const block = await readBlock(handle, offset, size);
      bytesRead += size;
      let blockEnd = size;
      if (skip) {
        const split = block.lastIndexOf(10);
        if (split < 0) { firstBlock = false; continue; }
        blockEnd = split + 1;
        skip = false;
      }
      const data = fringe.length ? Buffer.concat([block.subarray(0, blockEnd), fringe]) : block.subarray(0, blockEnd);
      const nl = data.indexOf(10);
      const from = offset ? (nl < 0 ? data.length : nl + 1) : 0;
      fringe = data.subarray(0, from);
      if (fringe.length > MAX_LINE) { fringe = Buffer.alloc(0); skip = true; }
      const raw = data.toString("utf8", from).split("\n");
      if (firstPass && resumeAt === file.size && from < data.length && !lines.length && raw.at(-1)) {
        try { JSON.parse(raw.at(-1)); }
        catch { resumeAt -= Buffer.byteLength(raw.pop()); }
      }
      const older = compact(raw);
      if (older.length) {
        lines = older.concat(lines);
        state = inspect(lines, observedTurnId);
      }
      firstBlock = false;
      if (state.complete) break;
      if (state.explicitTerminal && !observedTurnId) limit = Math.min(limit, TERMINAL_BUDGET);
    }

    const metadata = tail || await head(handle, file.size, Math.max(0, budget - bytesRead));
    if (!tail) bytesRead += metadata.bytesRead;
    const prefix = {};
    if (offset && state.complete) {
      const prior = settings(lines, state.index, metadata.threadId);
      if (prior.appliedTier === undefined || !prior.appliedEffort) {
        const size = Math.min(offset, 2 * CHUNK_BYTES, budget - bytesRead);
        if (size > 0) {
          const block = await readBlock(handle, offset - size, size);
          bytesRead += size;
          const raw = Buffer.concat([block, fringe]).toString("utf8").split("\n");
          if (offset > size) raw.shift();
          Object.assign(prefix, settings(raw, raw.length, metadata.threadId));
        }
      }
    }
    const partial = offset > 0 && !state.complete;
    const backfill = partial && (!state.explicitTerminal || observedTurnId);
    // A boundary inside a very large line must still make forward progress.
    const rewind = fringe.length < Math.min(INITIAL_BYTES, bytesRead) ? fringe.length : 0;
    return { ...metadata, ...prefix, lines, bytesRead, resumeAt,
      partial: Boolean(partial || tail?.trimmed), before: backfill ? offset + rewind : 0,
      skipPrefix: skip || fringe.length > rewind };
  } finally { await handle.close(); }
}

module.exports = { readLogWindow };
