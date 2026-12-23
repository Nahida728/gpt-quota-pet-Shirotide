const { AppServerClient } = require("./app-server-client");
const {
  createQuotaStateStore,
  isStateWriteError,
  normalizeTaskPerformanceRecords
} = require("./store");
const {
  normalizeQuotaResponse,
  normalizeReceivedResetHistory,
  normalizeConsumedResetHistory
} = require("./quota-normalizer");
const { normalizeTokenUsageResponse, combineTokenUsage } = require("./token-usage");
const {
  CodexSubscriptionReader,
  normalizeSubscriptionDetails
} = require("./subscription-service");
const {
  CodexCostUsageReader,
  normalizeCodexCostUsageResult
} = require("./codex-cost-usage");
const {
  CodexActiveTaskReader,
  normalizeActiveTaskResult
} = require("./codex-active-tasks");
const {
  CodexDesktopVersionDetector,
  evaluateClientUpdate
} = require("./codex-update-service");

const { ResetCheckpointReader } = require("./reset-checkpoints");
const { CodexReserveReader } = require("./codex-reserve");
const { LocalUsageClient } = require("./local-usage-client");

const { TaskReconciler } = require("./task-reconciler");

function historyCostPerSecond(snapshot) {
  const sample = snapshot?.costRateSample;
  return Number.isSafeInteger(sample?.seconds) && sample.seconds > 0 && Number.isFinite(sample.usd) && sample.usd >= 0
    ? sample.usd / sample.seconds : null;
}

function updateTaskPerformanceRecords(
  previous,
  tasks,
  now,
  history = null,
  newlyTerminalTasks = []
) {
  const records = normalizeTaskPerformanceRecords([{
    taskPerformanceRecords: previous
  }]);
  let changed = false;
  let historyChanged = false;

  if (history?.available) {
    const integerFields = [
      "totalTaskCount",
      "timedTaskCount",
      "totalElapsedSeconds",
      "completedTaskCount",
      "manualInterruptedTaskCount",
      "abnormalInterruptedTaskCount",
      "managedStoppedTaskCount"
    ];
    for (const key of integerFields) {
      const value = Math.max(0, Math.floor(Number(history[key]) || 0));
      if (value > records[key]) {
        records[key] = value;
        changed = true;
        historyChanged = true;
      }
    }
    const totalCost = Number(history.totalEstimatedCostUsd);
    if (
      Number.isFinite(totalCost) &&
      totalCost >= 0 &&
      totalCost > records.totalEstimatedCostUsd
    ) {
      records.totalEstimatedCostUsd = totalCost;
      changed = true;
      historyChanged = true;
    }
    const historyLongest = Math.max(
      0,
      Math.floor(Number(history.longestElapsedSeconds) || 0)
    );
    if (historyLongest > records.longestElapsedSeconds) {
      records.longestElapsedSeconds = historyLongest;
      records.longestRecordedAt = now;
      changed = true;
      historyChanged = true;
    }
    const historyHighestCost = Number(history.highestEstimatedCostUsd);
    if (
      Number.isFinite(historyHighestCost) &&
      historyHighestCost >= 0 &&
      historyHighestCost > records.highestEstimatedCostUsd
    ) {
      records.highestEstimatedCostUsd = historyHighestCost;
      records.highestCostRecordedAt = now;
      changed = true;
      historyChanged = true;
    }
    if (
      Number.isFinite(history.observedAt) &&
      (
        !Number.isFinite(records.historyObservedAt) ||
        history.observedAt > records.historyObservedAt
      )
    ) {
      records.historyObservedAt = history.observedAt;
      records.historyTruncated = Boolean(history.truncated);
      changed = true;
    }
  }

  if ((!history?.available || history.deferred) && newlyTerminalTasks.length) {
    for (const task of newlyTerminalTasks) {
      const elapsed = Math.max(0, Math.floor(Number(task?.elapsedSeconds) || 0));
      const cost = Number(task?.estimatedCostUsd);
      records.totalTaskCount += 1;
      if (task?.durationKnown !== false) {
        records.timedTaskCount += 1;
        records.totalElapsedSeconds += elapsed;
      }
      if (Number.isFinite(cost) && cost >= 0) {
        records.totalEstimatedCostUsd += cost;
      }
      if (task?.outcome === "completed") records.completedTaskCount += 1;
      else if (task?.outcome === "manual-interrupted") {
        records.manualInterruptedTaskCount += 1;
      } else if (task?.outcome === "managed-stopped") {
        records.managedStoppedTaskCount += 1;
      } else {
        records.abnormalInterruptedTaskCount += 1;
      }
    }
    records.historyObservedAt = now;
    changed = true;
    historyChanged = true;
  }

  for (const task of tasks) {
    const elapsed = Math.max(0, Math.floor(Number(task?.elapsedSeconds) || 0));
    if (elapsed > records.longestElapsedSeconds) {
      records.longestElapsedSeconds = elapsed;
      records.longestRecordedAt = now;
      changed = true;
    }
    const cost = Number(task?.estimatedCostUsd);
    if (Number.isFinite(cost) && cost >= 0 && cost > records.highestEstimatedCostUsd) {
      records.highestEstimatedCostUsd = cost;
      records.highestCostRecordedAt = now;
      changed = true;
    }
  }
  return { records, changed, historyChanged };
}

class QuotaService {
  constructor({
    appStatePath,
    state,
    client,
    versionDetector,
    costUsageReader,
    activeTaskReader,
    subscriptionReader,
    checkpointReader,
    reserveReader,
    fetchImpl
  } = {}) {
    this.client = client || new AppServerClient();
    this.versionDetector = versionDetector || new CodexDesktopVersionDetector();
    this.costUsageReader = costUsageReader || new CodexCostUsageReader();
    this.activeTaskReader = activeTaskReader || new CodexActiveTaskReader();
    if (!client && !costUsageReader && !activeTaskReader) {
      this.localUsage = new LocalUsageClient();
      this.costUsageReader = { read: (now, previous) => this.localUsage.read("cost", now, previous) };
      this.activeTaskReader = { read: (now, previous) => this.localUsage.read("tasks", now, previous) };
    }
    this.subscriptionReader = subscriptionReader || new CodexSubscriptionReader();
    this.checkpointReader = checkpointReader || (!client ? new ResetCheckpointReader({ fetchImpl }) : null);
    this.reserveReader = reserveReader || (!client ? new CodexReserveReader({ fetchImpl }) : null);
    this.state = state || createQuotaStateStore(appStatePath);
    // Retire the old local inference permanently; immutable archives are kept,
    // but their inferred official resets cannot return through reconciliation.
    const initialize = () => {
      this.state.data.officialResetSource = "community";
      this.state.data.officialResetHistory = [];
      this.state.data.officialResetAt = null;
    };
    if (this.state.ready) this.ready = this.state.ready.then(initialize);
    else initialize();
    this.inFlight = null;
    this.activeTaskInFlight = null;
    this.taskReconciler = new TaskReconciler();
    this.lastTaskRecordWriteAt = 0;
  }

  async read({ forceCheckpoints = false } = {}) {
    if (this.ready) await this.ready;
    if (this.disposed) return null;
    if (this.inFlight) return this.inFlight;
    // A helper may still accept writes after its quota session has gone stale.
    // Explicit refreshes after startup get a fresh, monitor-owned connection.
    if (forceCheckpoints && this.currentRead && this.client.initialized) this.client.dispose();
    const attempt = {};
    this.currentRead = attempt;
    const pending = this.performRead({ forceCheckpoints, attempt }).finally(() => {
      if (this.inFlight === pending) this.inFlight = null;
    });
    this.inFlight = pending;
    return pending;
  }

  interruptRead() {
    if (!this.inFlight) return;
    this.currentRead = null;
    this.inFlight = null;
    this.client.dispose();
  }

  async rescanCost() {
    if (this.ready) await this.ready;
    if (this.disposed) return null;
    if (this.fullScanInFlight) return this.fullScanInFlight;
    this.fullScanInFlight = (async () => {
      if (this.inFlight) await this.inFlight;
      const now = Date.now();
      let raw;
      if (this.localUsage) raw = await this.localUsage.read("rescan", now, this.state.data.tokenCostSnapshot);
      else {
        this.costUsageReader.requestFullScan();
        raw = await this.costUsageReader.read(now, this.state.data.tokenCostSnapshot, { force: true });
      }
      const result = normalizeCodexCostUsageResult(raw, this.state.data, now, this.state.data.tokenUsageSnapshot);
      if (result.persistence.tokenCostSnapshot) this.state.set("tokenCostSnapshot", result.persistence.tokenCostSnapshot, { forceBackup: true });
      this.scheduleCostScan();
      return withoutPersistence(result);
    })().finally(() => { this.fullScanInFlight = null; });
    return this.fullScanInFlight;
  }

  scheduleCostScan(delay = 2000) {
    const snapshot = this.state.data.tokenCostSnapshot;
    if (this.disposed || this.costScanTimer || !(snapshot?.rescanPending?.length || snapshot?.scanProgress?.pendingFiles)) return;
    if (snapshot.scanProgress?.deferredFiles >= snapshot.scanProgress?.pendingFiles &&
        snapshot.scanProgress?.deferredFiles > 0) delay = Math.max(delay, 60000);
    this.costScanTimer = setTimeout(async () => {
      this.costScanTimer = null;
      const started = Date.now();
      try {
        this.costScanInFlight = (async () => {
          const raw = this.localUsage ? await this.localUsage.read("resume", started, this.state.data.tokenCostSnapshot)
            : await this.costUsageReader.read(started, this.state.data.tokenCostSnapshot, { force: true });
          const result = normalizeCodexCostUsageResult(raw, this.state.data, Date.now(), this.state.data.tokenUsageSnapshot);
          if (result.persistence.tokenCostSnapshot) this.state.set("tokenCostSnapshot", result.persistence.tokenCostSnapshot);
          this.onCostSnapshot?.(withoutPersistence(result));
        })();
        await this.costScanInFlight;
      } catch {} finally {
        this.costScanInFlight = null;
        // Bounded 64 MiB passes, off the main thread, with at most 20% duty.
        this.scheduleCostScan(Math.max(2000, Math.min(30000, (Date.now() - started) * 4)));
      }
    }, delay);
    this.costScanTimer.unref?.();
  }

  async readActiveTasks(now = Date.now()) {
    if (this.ready) await this.ready;
    if (this.disposed) return normalizeActiveTaskResult(null, now);
    if (this.activeTaskInFlight) return this.activeTaskInFlight;
    const previousHistorySnapshot = this.state.data.taskHistorySnapshot || {
      legacyFloor: this.state.data.taskPerformanceRecords || null
    };
    this.activeTaskInFlight = Promise.resolve()
      .then(() => this.activeTaskReader?.read?.(now, previousHistorySnapshot))
      .then(raw => normalizeActiveTaskResult(raw, now))
      .then(result => {
        const { pendingTasks, goalHandoffs, nestedSteps, continuedTurnIds } = this.taskReconciler.reconcile(result, now);
        const measured = result.lastMeasuredFirstToken;
        if (measured && measured.endedAt >= (this.lastMeasuredFirstToken?.endedAt ?? 0)) {
          this.lastMeasuredFirstToken = measured;
        }
        const streamed = result.lastStreamingTiming;
        if (streamed && streamed.endedAt >= (this.lastStreamingTiming?.endedAt ?? 0)) {
          this.lastStreamingTiming = streamed;
        }

        const recordUpdate = updateTaskPerformanceRecords(
          this.latestTaskRecords || this.state.data.taskPerformanceRecords,
          [...result.tasks.filter(task => !task.awaitingEvidence), ...pendingTasks],
          now,
          result.history,
          pendingTasks
        );
        const historySnapshotChanged = result.historySnapshot && (
          JSON.stringify(this.state.data.taskHistorySnapshot || null) !==
          JSON.stringify(result.historySnapshot)
        );
        this.latestTaskRecords = recordUpdate.records;
        if (historySnapshotChanged) {
          this.state.data.taskHistorySnapshot = result.historySnapshot;
        }
        if (recordUpdate.changed && (pendingTasks.length || historySnapshotChanged || now - this.lastTaskRecordWriteAt >= 30000)) {
          try {
            this.state.set(
              "taskPerformanceRecords",
              recordUpdate.records,
              {
                forceBackup: pendingTasks.length > 0 ||
                  recordUpdate.historyChanged
              }
            );
            this.lastTaskRecordWriteAt = now;
          } catch {}
        } else if (historySnapshotChanged) {
          try {
            this.state.set("taskHistorySnapshot", result.historySnapshot);
          } catch {}
        }
        const { terminalTasks, history, historySnapshot, ...publicResult } = result;
        return {
          ...publicResult,
          lastMeasuredFirstToken: this.lastMeasuredFirstToken ?? null,
          lastStreamingTiming: this.lastStreamingTiming ?? null,
          nestedSteps,
          continuedTurnIds,
          pendingTasks: [...pendingTasks, ...goalHandoffs],
          completedTasks: [...pendingTasks, ...goalHandoffs],
          historyCostPerSecond: historyCostPerSecond(this.state.data.taskHistorySnapshot),
          records: recordUpdate.records
        };
      })
      .catch(() => ({
        ...this.taskReconciler.retainUnconfirmed(normalizeActiveTaskResult(null, now), now),
        lastMeasuredFirstToken: this.lastMeasuredFirstToken ?? null,
        lastStreamingTiming: this.lastStreamingTiming ?? null,
        pendingTasks: [],
        completedTasks: [],
        historyCostPerSecond: historyCostPerSecond(this.state.data.taskHistorySnapshot),
        records: this.latestTaskRecords || normalizeTaskPerformanceRecords([this.state.data])
      }))
      .finally(() => {
        this.activeTaskInFlight = null;
      });
    return this.activeTaskInFlight;
  }

  persistSnapshot(key, value) {
    if (this.disposed) return;
    try {
      this.state.set(key, value);
      this.snapshotWriteError = null;
    } catch (error) {
      if (!isStateWriteError(error)) throw error;
      if (error.code !== this.snapshotWriteError) console.warn("Quota state write deferred:", error.code);
      this.snapshotWriteError = error.code;
    }
  }

  async performRead({ forceCheckpoints = false, attempt } = {}) {
    const checkedAt = Date.now();
    const checkpointPromise = this.checkpointReader?.read(checkedAt, this.state.data.resetCheckpointSnapshot, { force: forceCheckpoints })
      .then(checkpoint => {
        if (checkpoint?.available) this.persistSnapshot("resetCheckpointSnapshot", checkpoint);
        if (!this.disposed && checkpoint) {
          this.latestCheckpoints = checkpoint;
          const { observedAt, cached, ...content } = checkpoint;
          const fingerprint = JSON.stringify(content);
          if (fingerprint !== this.lastCheckpointFingerprint) {
            this.lastCheckpointFingerprint = fingerprint;
            this.onCheckpoints?.(checkpoint);
          }
        }
        return checkpoint;
      }).catch(() => null) || Promise.resolve(null);
    const current = () => !this.disposed && this.currentRead === attempt;
    const quotaPromise = Promise.resolve().then(() => current() && this.client.readRateLimits());
    const versionPromise = this.versionDetector.read(checkedAt, { force: forceCheckpoints }).catch(() => null);
    const tokenUsagePromise = typeof this.client.readTokenUsage === "function"
      ? Promise.resolve().then(() => current() ? this.client.readTokenUsage() : null).catch(() => null)
      : Promise.resolve(null);
    const tokenCostPromise = typeof this.costUsageReader?.read === "function"
      ? Promise.resolve()
        .then(() => this.costUsageReader.read(checkedAt, this.state.data.tokenCostSnapshot))
        .catch(() => null)
      : Promise.resolve(null);
    const activeTasksPromise = this.readActiveTasks(checkedAt);
    const subscriptionPromise = typeof this.subscriptionReader?.read === "function"
      ? Promise.resolve().then(() => this.subscriptionReader.read()).catch(() => null)
      : Promise.resolve(null);
    let data = null, errorCode = null, received = false;
    try {
      const raw = await quotaPromise;
      if (!current()) return null;
      received = true;
      const normalized = normalizeQuotaResponse(raw, this.state.data, Math.floor(checkedAt / 1000), { officialResetSource: "community" });
      if (!normalized.windows.weekly && !normalized.windows.fiveHour) throw new Error("CODEX_QUOTA_UNAVAILABLE");
      const { persistence, ...quota } = normalized;
      data = quota;
      Object.assign(this.state.data, persistence);
    } catch (error) {
      if (!current()) return null;
      if (received || !(this.client instanceof AppServerClient)) this.client.dispose();
      const message = String(error?.message || error);
      errorCode = "NETWORK_ERROR";
      if (message.includes("CODEX_NOT_INSTALLED")) errorCode = "CODEX_NOT_INSTALLED";
      else if (/timeout/i.test(message)) errorCode = "TIMEOUT";
      else if (/not logged|unauthor|auth|not signed|api[ _-]?key|\b401\b/i.test(message)) errorCode = "NOT_LOGGED_IN";
    }
    const reservePromise = data && !data.reserve && this.reserveReader
      ? Promise.resolve().then(() => this.reserveReader.read()).catch(() => null) : null;
    const quota = {
      checkedAt, online: Boolean(data), data, errorCode,
      lastSuccessfulAt: data ? checkedAt : this.state.get("lastSuccessfulAt", null),
      receivedResetHistory: data?.events.newReset.history ?? normalizeReceivedResetHistory(this.state.data),
      consumedResetHistory: data?.events.manualReset.history ?? normalizeConsumedResetHistory(this.state.data),
      ...(!data && { officialResetHistory: [] })
    };
    // Remote connectivity depends only on validated quota windows. Allow fast
    // secondary reads to join this frame; deliver slower ones separately.
    const resolved = [];
    const extras = Promise.all([tokenUsagePromise, tokenCostPromise, activeTasksPromise, versionPromise,
      subscriptionPromise, reservePromise, this.onCheckpoints ? null : checkpointPromise]
      .map((source, index) => Promise.resolve(source).then(value => (resolved[index] = value))));
    const finish = ([usage, cost, activeTasks, version, subscriptionRaw, reserve, checkpoints]) => {
      if (!current()) return null;
      const account = normalizeTokenUsageResponse(data ? usage : null, this.state.data, checkedAt);
      const tokenCost = normalizeCodexCostUsageResult(cost, this.state.data, checkedAt, account);
      const tokenUsage = combineTokenUsage(account, tokenCost);
      const clientUpdate = evaluateClientUpdate(version, this.state.data, checkedAt);
      const subscription = normalizeSubscriptionDetails(subscriptionRaw, {
        planType: data?.planType, totalWorkDays: account.totalWorkDays
      }, Math.floor(checkedAt / 1000));
      Object.assign(this.state.data, data && tokenUsage.persistence, tokenCost.persistence, clientUpdate.persistence);
      this.persistSnapshot(data ? "lastSuccessfulAt" : "lastClientVersionCheckAt", checkedAt);
      this.scheduleCostScan();
      if (activeTasks) {
        // A supplemental snapshot must not repeat a one-shot task handoff.
        this.lastTasks = { ...activeTasks, pendingTasks: [], completedTasks: [], nestedSteps: [] };
      }
      const tasks = activeTasks || this.lastTasks || {
        ...normalizeActiveTaskResult(null, checkedAt),
        records: this.latestTaskRecords || normalizeTaskPerformanceRecords([this.state.data])
      };
      return { ...quota, activeTasks: tasks, clientUpdate, subscription,
        tokenUsage: withoutPersistence(tokenUsage), tokenCost: withoutPersistence(tokenCost),
        data: reserve ? { ...data, reserve } : data,
        resetCheckpoints: checkpoints ?? this.latestCheckpoints ?? null };
    };
    if (!this.onSupplement) return finish(await extras);
    let timer;
    const ready = await Promise.race([extras, new Promise(resolve => {
      timer = setTimeout(() => resolve(null), 150);
    })]);
    clearTimeout(timer);
    if (!current()) return null;
    if (ready) return finish(ready);
    const first = finish(resolved);
    extras.then(values => {
      if (resolved[2] && resolved[2] === first.activeTasks) values[2] = this.lastTasks;
      return finish(values);
    }).then(snapshot => {
      if (snapshot && current()) this.onSupplement?.(snapshot);
    }).catch(() => {});
    return first;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.costScanTimer) clearTimeout(this.costScanTimer);
    if (this.latestTaskRecords) {
      try { this.state.set("taskPerformanceRecords", this.latestTaskRecords); } catch {}
    }
    this.client.dispose();
    this.localUsage?.dispose();
  }
}

function withoutPersistence(value) {
  const result = { ...value };
  delete result.persistence;
  return result;
}

module.exports = { QuotaService, AppServerClient };
