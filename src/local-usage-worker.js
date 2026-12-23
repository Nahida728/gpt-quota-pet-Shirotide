const { parentPort, workerData } = require("node:worker_threads");

// Historical JSON parsing runs off the Electron main thread, in bounded passes.
const reader = workerData !== "cost"
  ? new (require("./codex-active-tasks").CodexActiveTaskReader)({ maxHistoryTotalBytes: 64 * 1024 * 1024, historyCacheMs: 0 })
  : new (require("./codex-cost-usage").CodexCostUsageReader)({ cacheMs: 30000, maxTotalBytes: 64 * 1024 * 1024 });
let queue = Promise.resolve();
parentPort.on("message", request => {
  queue = queue.then(async () => {
    try {
      if (workerData !== "cost" ? request.kind !== workerData : !["cost", "rescan", "resume"].includes(request.kind)) {
        throw new Error("INVALID_READER");
      }
      if (request.kind === "rescan") reader.requestFullScan();
      let result;
      if (request.kind === "history") {
        reader.refreshContext();
        result = await reader.readHistory(request.now, "", request.previous);
      } else {
        result = await reader.read(request.now, request.previous, {
          liveOnly: request.kind === "tasks", force: request.kind === "resume" || request.kind === "rescan"
        });
      }
      parentPort.postMessage({ id: request.id, result });
    } catch { parentPort.postMessage({ id: request.id, failed: true }); }
  });
});
