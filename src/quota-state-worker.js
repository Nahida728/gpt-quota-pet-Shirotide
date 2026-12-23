const { parentPort, workerData } = require("node:worker_threads");
const { createQuotaStateStore } = require("./store");

// Only this worker touches the quota file. Recovery and the append-only
// archives use the same reconciliation rules as synchronous store clients.
const state = createQuotaStateStore(workerData, { recoveryIndex: true });
parentPort.postMessage({ data: state.data });
parentPort.on("message", ({ id, changes, forceBackup }) => {
  try {
    Object.assign(state.data, changes);
    state.commit({ forceBackup });
    parentPort.postMessage({ id });
  } catch (error) {
    parentPort.postMessage({ id, error: error.code || "STATE_WRITE_FAILED" });
  }
});
