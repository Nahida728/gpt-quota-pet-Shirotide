const fs = require("node:fs");
const { getRefreshDelay, ACTIVE_REFRESH_MS } = require("./refresh-policy");
const { discoverCodexSources } = require("./codex-sources");
const REMOTE_GAP_MS = 3000;

class RealtimeSync {
  constructor({ service, onSnapshot, onTasks, root,
    watch = fs.watch, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    Object.assign(this, { service, onSnapshot, onTasks, root, watch, now, setTimer, clearTimer });
    this.lastRemoteAt = -Infinity; this.lastLocalAt = -Infinity; this.localWorkMs = 0;
    this.localDirty = false; this.remoteDirty = false; this.watchers = []; this.watchedRoots = new Set();
    this.offlineAttempts = 0;
    this.service.onSupplement = snapshot => {
      if (this.stopped || this.latest?.checkedAt !== snapshot.checkedAt) return;
      this.latest = snapshot;
      this.onSnapshot?.(snapshot);
    };
  }
  start() {
    if (this.started || this.stopped) return;
    this.started = true;
    this.syncWatchers();
    this.service.client.onChange = () => this.requestRemote();
    this.scheduleFallback();
  }
  syncWatchers() {
    const sources = this.root ? { homes: [this.root], sqliteHomes: [], registries: [] } : discoverCodexSources();
    const roots = new Map([...sources.homes.map(root => [root, "home"]),
      ...sources.sqliteHomes.filter(root => !sources.homes.includes(root)).map(root => [root, "sqlite"]),
      ...sources.registries.map(root => [root, "registry"])]);
    for (const [root, kind] of roots) {
      if (this.watchedRoots.has(root)) continue;
      try {
        const watcher = this.watch(root, { recursive: kind === "home", persistent: false }, (_event, filename) => {
          if (kind === "registry") { this.localDirty = true; this.scheduleLocal(); return; }
          this.changed(filename);
        });
        watcher.on?.("error", () => {}); this.watchers.push(watcher); this.watchedRoots.add(root);
      } catch {} // Missing/new instances are retried by the bounded fallback.
    }
  }
  changed(filename) {
    const name = String(filename || "").replace(/\\/g, "/");
    if (!name || /^(?:sessions|archived_sessions)\/.*\.jsonl(?:\.zst)?$/i.test(name)) {
      this.localDirty = true; this.scheduleLocal(); this.requestRemote();
    } else if (/^(?:goals_1|state_5|thread_history_1)\.sqlite(?:-wal)?$/.test(name)) {
      // SQLite readers update -shm read marks even in read-only mode. Watching
      // that file turns our own query into an endless notification loop.
      this.localDirty = true; this.scheduleLocal();
    } else if (name === "auth.json") this.requestRemote();
  }
  scheduleLocal() {
    if (this.stopped || this.localTimer || this.localInFlight || !this.localDirty) return;
    // At most ~20% of a core's wall time, one coalesced follow-up, no growing queue.
    const delay = Math.max(180, Math.min(15000, this.localWorkMs * 4) - (this.now() - this.lastLocalAt));
    this.localTimer = this.setTimer(() => { this.localTimer = null; this.readLocal(); }, delay);
    this.localTimer.unref?.();
  }
  async readLocal() {
    if (this.stopped || this.localInFlight) return;
    this.localDirty = false; this.localInFlight = true;
    const started = this.now();
    try {
      const result = await this.service.readActiveTasks(started);
      this.latestTasks = result;
      const stableTask = task => { const { elapsedSeconds, ...stable } = task; return stable; };
      const fingerprint = JSON.stringify({
        tasks: (result.tasks || []).map(stableTask), latestTask: result.latestTask,
        goals: result.goals, nestedSteps: result.nestedSteps, continuedTurnIds: result.continuedTurnIds,
        lastMeasuredFirstToken: result.lastMeasuredFirstToken,
        lastStreamingTiming: result.lastStreamingTiming,
        pendingTasks: result.pendingTasks, available: result.available, truncated: result.truncated,
        records: Object.fromEntries(Object.entries(result.records || {}).filter(([key]) => !/At$/.test(key)))
      });
      if (!this.stopped && fingerprint !== this.lastLocalFingerprint) {
        this.lastLocalFingerprint = fingerprint; this.onTasks?.(result);
      }
    } catch {} finally {
      this.localWorkMs = Math.max(0, this.now() - started); this.lastLocalAt = this.now();
      this.localInFlight = false; this.scheduleLocal();
    }
  }
  requestRemote() {
    if (this.stopped) return;
    this.remoteDirty = true;
    if (this.remoteTimer || this.remoteInFlight) return;
    const delay = Math.max(250, this.minimumGap() - (this.now() - this.lastRemoteAt));
    this.remoteTimer = this.setTimer(() => { this.remoteTimer = null; this.refresh().catch(() => {}); }, delay);
    this.remoteTimer.unref?.();
  }
  minimumGap() {
    return Math.min(ACTIVE_REFRESH_MS, REMOTE_GAP_MS * 2 ** Math.max(0, this.offlineAttempts - 1));
  }
  async refresh({ forceCheckpoints = false } = {}) {
    if (this.stopped) return null;
    if (this.remoteInFlight) {
      if (!forceCheckpoints || this.forced && this.now() - this.startedAt < REMOTE_GAP_MS) return this.remoteInFlight;
      // One manual retry can preempt a stalled automatic read. Further taps
      // join that retry instead of tearing down its newly started process.
      this.service.interruptRead();
    }
    if (this.remoteTimer) this.clearTimer(this.remoteTimer);
    if (this.fallbackTimer) this.clearTimer(this.fallbackTimer);
    this.fallbackTimer = null;
    this.remoteTimer = null; this.remoteDirty = false;
    this.startedAt = this.now();
    this.forced = forceCheckpoints;
    const pending = this.service.read({ forceCheckpoints }).then(snapshot => {
      if (this.stopped || this.remoteInFlight !== pending || !snapshot) return null;
      this.offlineAttempts = snapshot.online ? 0 : Math.min(5, this.offlineAttempts + 1);
      this.latest = snapshot;
      this.onSnapshot?.(snapshot);
      return snapshot;
    }).finally(() => {
      if (this.remoteInFlight !== pending) return;
      this.lastRemoteAt = this.now(); this.remoteInFlight = null;
      if (this.remoteDirty) this.requestRemote();
      this.scheduleFallback();
    });
    this.remoteInFlight = pending;
    return pending;
  }
  scheduleFallback() {
    if (this.stopped) return;
    if (this.fallbackTimer) this.clearTimer(this.fallbackTimer);
    const delay = this.latest?.online ? getRefreshDelay(this.latest.activeTasks)
      : this.offlineAttempts ? this.minimumGap() : ACTIVE_REFRESH_MS;
    this.fallbackTimer = this.setTimer(() => {
      this.fallbackTimer = null;
      this.syncWatchers();
      this.localDirty = true; this.scheduleLocal();
      if (!this.remoteTimer) this.refresh().catch(() => {});
    }, delay);
    this.fallbackTimer.unref?.();
  }
  dispose() {
    this.stopped = true;
    for (const timer of [this.localTimer, this.remoteTimer, this.fallbackTimer]) if (timer) this.clearTimer(timer);
    for (const watcher of this.watchers) watcher.close();
    this.service.client.onChange = null;
    this.service.onSupplement = null;
  }
}
module.exports = { RealtimeSync };
