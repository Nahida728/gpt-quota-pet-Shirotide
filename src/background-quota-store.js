const path = require("node:path");
const { Worker } = require("node:worker_threads");

class BackgroundQuotaStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = {};
    this.saved = {};
    this.sequence = 0;
    this.ready = this.start();
  }

  start() {
    const worker = new Worker(path.join(__dirname, "quota-state-worker.js"), { workerData: this.filePath });
    this.worker = worker;
    this.starting = true;
    return new Promise((resolve, reject) => {
      const failed = error => {
        if (this.worker !== worker) return;
        this.worker = null;
        this.starting = false;
        this.forceBackup ||= this.pending?.forceBackup;
        this.error = "STATE_WORKER_EXITED";
        this.pending?.resolve(false);
        this.pending = null;
        reject(error);
      };
      worker.once("error", failed);
      worker.once("exit", () => failed(new Error("STATE_WORKER_EXITED")));
      worker.on("message", message => {
        if (this.worker !== worker) return;
        if (message.data) {
          this.starting = false;
          if (!this.loaded) {
            this.data = message.data;
            this.saved = { ...this.data };
            this.loaded = true;
          } else this.saved = {};
          resolve();
          return;
        }
        if (this.pending?.id !== message.id) return;
        const pending = this.pending;
        this.pending = null;
        if (message.error) {
          // The writer may already have changed its in-memory state. Replay
          // all fields, including a preference reverted to its prior value.
          this.saved = {};
          this.forceBackup ||= pending.forceBackup;
          if (message.error !== this.error) console.warn("Quota state write deferred:", message.error);
        } else {
          this.saved = pending.snapshot;
        }
        this.error = message.error;
        pending.resolve(!message.error);
        if (this.dirty) this.send();
      });
    });
  }

  get(key, fallback) { return Object.hasOwn(this.data, key) ? this.data[key] : fallback; }

  set(key, value, { forceBackup = false } = {}) {
    if (!this.loaded || this.closed) throw new Error("STATE_NOT_READY");
    this.data[key] = value;
    this.forceBackup ||= forceBackup;
    this.dirty = true;
    this.send();
  }

  // Snapshot fields are replaced, never mutated in place. Coalesce bursts
  // behind one durable commit, sending only changed top-level fields.
  send() {
    if (this.pending || this.closed || this.starting) return;
    if (!this.worker) {
      this.ready = this.start();
      this.ready.then(() => this.send(), () => {});
      return;
    }
    const snapshot = { ...this.data };
    const changes = Object.fromEntries(Object.entries(snapshot).filter(([key, value]) => this.saved[key] !== value));
    const id = ++this.sequence;
    const { promise, resolve } = Promise.withResolvers();
    this.pending = { id, snapshot, forceBackup: this.forceBackup, promise, resolve };
    this.dirty = false;
    this.forceBackup = false;
    try {
      this.worker.postMessage({ id, changes, forceBackup: this.pending.forceBackup });
    } catch (error) {
      this.error = "STATE_SEND_FAILED";
      this.forceBackup = this.pending.forceBackup;
      this.pending = null;
      resolve(false);
      throw error;
    }
  }

  async flush() {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.worker && this.loaded) this.send();
      await this.ready;
      if ((this.error || this.dirty) && !this.pending) this.send();
      while (this.pending) await this.pending.promise;
      if (this.worker && !this.error && !this.dirty) return;
    }
    throw new Error("STATE_WRITE_FAILED");
  }

  async close() {
    try { await this.flush(); }
    finally {
      this.closed = true;
      const worker = this.worker;
      this.worker = null;
      await worker?.terminate();
    }
  }
}

module.exports = { BackgroundQuotaStore };
