const LIMIT = 160;
const versionPattern = /^\d+(?:\.\d+){1,5}(?:-[\w.-]{1,40})?$/;

class NotificationCenter {
  constructor(store, notify, now = Date.now) {
    this.store = store;
    this.notify = notify;
    this.now = now;
    const saved = store.get('center');
    this.state = saved && Array.isArray(saved.items) && saved.cursors
      ? saved : { items: [], cursors: {}, since: now(), revision: 0 };
  }
  snapshot() {
    const { items, revision } = this.state;
    return { items, revision, unread: items.filter(item => !item.read).length };
  }
  change(edit) {
    const previous = this.state;
    const next = { ...previous, items: [...previous.items], cursors: { ...previous.cursors } };
    const add = (kind, key, at, detail = {}, historical = false) => {
      const id = kind + '/' + key;
      if (!Number.isFinite(at) || at <= 0 || next.items.some(item => item.id === id)) return;
      if (next.items.length >= LIMIT && at < next.items[LIMIT - 1].at) return;
      next.items.push({ id, kind, at, ...detail, read: historical && at < next.since });
      next.items.sort((a, b) => b.at - a.at);
      next.items.length = Math.min(next.items.length, LIMIT);
    };
    edit(next, add);
    if (JSON.stringify(next) === JSON.stringify(previous)) return this.snapshot();
    next.revision++;
    this.store.set('center', next);
    this.state = next;
    this.notify?.(this.snapshot());
    return this.snapshot();
  }
  observeSnapshot(snapshot) {
    this.change((_next, add) => {
      for (const grant of snapshot.receivedResetHistory || []) {
        if (Number.isSafeInteger(grant.count) && grant.count > 0)
          add('credit', grant.detectedAt, grant.detectedAt * 1000, { count: grant.count }, true);
      }
      const client = snapshot.clientUpdate || {};
      if (client.pendingUpdate && versionPattern.test(client.pendingVersion))
        add('codexAvailable', client.pendingVersion, client.pendingDetectedAt || this.now(), { version: client.pendingVersion });
      for (const item of client.history || []) {
        if (versionPattern.test(item.toVersion))
          add('codexInstalled', item.toVersion + '/' + item.detectedAt, item.detectedAt, { version: item.toVersion }, true);
      }
      if (client.installedUpdateDetected && versionPattern.test(client.currentVersion))
        add('codexInstalled', client.currentVersion + '/' + client.detectedAt, client.detectedAt, { version: client.currentVersion }, true);
    });
    this.observeCheckpoints(snapshot.resetCheckpoints);
  }
  observeCheckpoints(report) {
    if (!report?.available) return;
    this.change((next, add) => {
      for (const event of report.events || [])
        add('globalReset', event.sourceUrl, event.at * 1000, {}, true);
      if (report.stale) return;
      const signal = report.commitment;
      if (signal) add('promise', signal.sourceUrl, signal.at, { targetAt: signal.window?.targetAt || null });
      const at = report.probabilityMode === 'source-experimental' ? report.forecast?.checkedAt : report.sourceCheckedAt;
      const { probability24: p24, probability48: p48 } = report;
      if (![at, p24, p48].every(Number.isFinite)) return;
      const last = next.cursors.probability;
      if (last && at <= last.at) return;
      const mode = report.probabilityMode, reset = report.latestAt;
      if (last && last.mode === mode && last.reset === reset && (p24 > last.p24 || p48 > last.p48)) {
        add('probability', at, at, { from24: last.p24, to24: p24, from48: last.p48, to48: p48 });
      }
      next.cursors.probability = { at, mode, reset, p24, p48 };
    });
  }
  observeUpdate(state) {
    if (state.status !== 'available' || !versionPattern.test(state.version)) return;
    this.change((next, add) => {
      if (next.cursors.monitorVersion === state.version) return;
      next.cursors.monitorVersion = state.version;
      add('monitorAvailable', state.version, this.now(), { version: state.version });
    });
  }
  markRead(ids) {
    if (!Array.isArray(ids)) return this.snapshot();
    const selected = new Set(ids.slice(0, LIMIT).filter(id => typeof id === 'string'));
    return this.change(next => {
      next.items = next.items.map(item => selected.has(item.id) && !item.read ? { ...item, read: true } : item);
    });
  }
}
module.exports = { NotificationCenter };
