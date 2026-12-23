const { Worker } = require("node:worker_threads");
const path = require("node:path");

class ReaderLane {
  constructor(kind) {
    this.kind = kind;
    this.pending = new Map();
    this.inFlight = new Map();
    this.nextId = 1;
    this.retryAt = 0;
  }
  start() {
    if (this.worker) return;
    if (this.disposed || Date.now() < this.retryAt) throw new Error("LOCAL_READER_UNAVAILABLE");
    const worker = new Worker(path.join(__dirname, "local-usage-worker.js"), {
      workerData: this.kind, resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 }
    });
    this.worker = worker;
    worker.unref();
    worker.on("message", message => {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id); clearTimeout(pending.timer);
      message.failed ? pending.reject(new Error("LOCAL_READER_FAILED")) : pending.resolve(message.result);
    });
    const closed = () => {
      if (this.worker !== worker) return;
      this.worker = null; this.retryAt = Date.now() + (this.kind === "tasks" ? 3000 : 30000);
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer); pending.reject(new Error("LOCAL_READER_UNAVAILABLE"));
      }
      this.pending.clear();
    };
    worker.on("error", closed); worker.on("exit", closed);
  }
  read(kind, now, previous) {
    if (this.inFlight.has(kind)) return this.inFlight.get(kind);
    const promise = Promise.resolve().then(() => {
      this.start();
      const worker = this.worker;
      return new Promise((resolve, reject) => {
        const id = this.nextId++;
        const timer = setTimeout(() => {
          this.pending.delete(id); reject(new Error("LOCAL_READER_TIMEOUT"));
          worker.terminate();
        }, 45000);
        timer.unref?.();
        this.pending.set(id, { resolve, reject, timer });
        try { worker.postMessage({ id, kind, now, previous }); }
        catch (error) { this.pending.delete(id); clearTimeout(timer); reject(error); }
      });
    }).finally(() => this.inFlight.delete(kind));
    this.inFlight.set(kind, promise);
    return promise;
  }
  dispose() {
    this.disposed = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error("LOCAL_READER_CLOSED")); }
    this.pending.clear(); this.worker?.terminate(); this.worker = null;
  }
}

// Cost rebuilds and live task snapshots must not share a queue or failure domain.
class LocalUsageClient {
  constructor() {
    this.tasks = new ReaderLane("tasks");
    this.history = new ReaderLane("history");
    this.cost = new ReaderLane("cost");
  }
  read(kind, now, previous) {
    if (kind !== "tasks") return this.cost.read(kind, now, previous);
    this.refreshHistory(previous);
    return this.tasks.read("tasks", now).then(result => ({
      ...result, history: this.latestHistory || previous
    }));
  }
  refreshHistory(previous) {
    if (this.history.disposed || this.historyTimer || this.history.inFlight.size) return;
    const started = Date.now();
    this.history.read("history", started, this.latestHistory || previous).then(history => {
      this.latestHistory = history;
    }).catch(() => {}).finally(() => {
      if (this.history.disposed) return;
      const delay = this.latestHistory?.workPending
        ? Math.max(1000, Math.min(30000, (Date.now() - started) * 4)) : 60000;
      this.historyTimer = setTimeout(() => {
        this.historyTimer = null;
        if (this.latestHistory?.workPending) this.refreshHistory();
      }, delay);
      this.historyTimer.unref();
    });
  }
  dispose() {
    clearTimeout(this.historyTimer);
    this.tasks.dispose();
    this.history.dispose();
    this.cost.dispose();
  }
}
module.exports = { LocalUsageClient };
