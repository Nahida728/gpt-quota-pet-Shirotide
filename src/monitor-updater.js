const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const semver = require('semver');

const { REPOSITORY, ASSET_PREFIX } = require('./brand');
const { readReleases, RELEASES_API, releaseNotes } = require('./release-notes');
const MAX_DOWNLOAD_BYTES = 384 * 1024 * 1024;
const NO_PROGRESS = { percent: 0, bytesPerSecond: 0, transferred: 0, total: 0 };

function progress({ percent, bytesPerSecond, transferred, total }) {
  const count = value => Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER) : 0;
  return { percent: Math.min(100, count(percent)), bytesPerSecond: count(bytesPerSecond),
    transferred: count(transferred), total: count(total) };
}

function selectPortableUpdate(releases, currentVersion) {
  if (!semver.valid(currentVersion) || !Array.isArray(releases)) return null;
  const beta = Boolean(semver.prerelease(currentVersion));
  const candidates = releases.filter(release => !release.draft && (beta || !release.prerelease))
    .map(release => ({ release, version: semver.valid(String(release.tag_name || '').replace(/^v/, '')) }))
    .filter(item => item.version && semver.gt(item.version, currentVersion) && (beta || !semver.prerelease(item.version)))
    .sort((a, b) => semver.rcompare(a.version, b.version));
  for (const { release, version } of candidates) {
    const name = `${ASSET_PREFIX}-${version}-portable-x64.exe`;
    const asset = release.assets?.find(asset => asset.name === name);
    const expectedUrl = `https://github.com/${REPOSITORY}/releases/download/v${version}/${name}`;
    if (asset?.browser_download_url !== expectedUrl || !/^sha256:[a-f0-9]{64}$/.test(asset.digest || '') ||
        !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_DOWNLOAD_BYTES) continue;
    return { version, url: expectedUrl, sha256: asset.digest.slice(7), size: asset.size, notes: releaseNotes(release.body, version) };
  }
  return null;
}

async function fileDigest(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function downloadVerified(update, destination, fetchImpl, onProgress = () => {}) {
  const response = await fetchImpl(update.url, { signal: AbortSignal.timeout(15 * 60 * 1000) });
  if (!response.ok || !response.body || Number(response.headers.get('content-length') || 0) > MAX_DOWNLOAD_BYTES) throw new Error('DOWNLOAD_FAILED');
  const handle = await fsp.open(destination + '.partial', 'w', 0o600);
  const hash = crypto.createHash('sha256');
  let bytes = 0, lastProgress = performance.now(), lastBytes = 0;
  try {
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > MAX_DOWNLOAD_BYTES || bytes > update.size) throw new Error('INVALID_SIZE');
      hash.update(chunk);
      await handle.writeFile(chunk);
      const now = performance.now();
      if (now - lastProgress >= 500 || bytes === update.size) {
        const rate = (bytes - lastBytes) * 1000 / Math.max(1, now - lastProgress);
        onProgress(progress({ percent: bytes / update.size * 100, bytesPerSecond: rate, transferred: bytes, total: update.size }));
        lastProgress = now;
        lastBytes = bytes;
      }
    }
    if (bytes !== update.size || hash.digest('hex') !== update.sha256) throw new Error('INVALID_DIGEST');
    await handle.sync();
  } catch (error) {
    await handle.close();
    await fsp.unlink(destination + '.partial').catch(() => {});
    throw error;
  }
  await handle.close();
  await fsp.rename(destination + '.partial', destination);
}

class MonitorUpdater {
  constructor({ app, store, fetchImpl = fetch, notify = () => {}, idle = () => false, prepareQuit = async () => {} }) {
    Object.assign(this, { app, store, fetchImpl, notify, idle, prepareQuit });
    this.state = { status: app.isPackaged ? 'idle' : 'development', currentVersion: app.getVersion(),
      version: null, revision: 0, notes: null, ...NO_PROGRESS };
    this.portableTarget = process.env.PORTABLE_EXECUTABLE_FILE ? path.resolve(process.env.PORTABLE_EXECUTABLE_FILE) : null;
    this.directory = path.join(app.getPath('userData'), 'monitor-updates');
  }
  snapshot() { return { ...this.state }; }
  publish(values) {
    if (this.disposed) return;
    Object.assign(this.state, values);
    this.state.revision++;
    this.notify(this.snapshot());
  }
  announce(version, notes, size = 0, lookup = false) {
    const notesPending = !notes && lookup;
    this.publish({ status: 'available', version, notes, ...NO_PROGRESS, total: size, notesPending });
    if (notesPending) this.loadNotes(version);
  }
  async loadNotes(version) {
    let notes = null;
    try {
      const release = await readReleases(this.fetchImpl, version);
      if (!release.draft && release.tag_name === 'v' + version && (!release.prerelease || semver.prerelease(this.app.getVersion()))) {
        notes = releaseNotes(release.body, version);
      }
    } catch { /* Notes are optional; the verified asset remains available. */ }
    if (this.state.version === version && !this.state.notes) this.publish({ notes, notesPending: false });
  }
  start() {
    if (!this.app.isPackaged) return;
    if (!this.portableTarget) this.configureInstaller();
    this.startTimer = setTimeout(() => this.check(), 15000); this.startTimer.unref();
    this.checkTimer = setInterval(() => this.check(), 6 * 60 * 60 * 1000); this.checkTimer.unref();
    // No timer reads conversations. Installation is deferred until observed tasks are idle.
    this.applyTimer = setInterval(() => { if (this.state.status === 'ready' && this.idle()) this.install().catch(() => {}); }, 30000);
    this.applyTimer.unref();
  }
  configureInstaller(autoUpdater = require('electron-updater').autoUpdater) {
    this.installer = autoUpdater;
    autoUpdater.logger = null;
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = Boolean(semver.prerelease(this.app.getVersion()));
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    const [owner, repo] = REPOSITORY.split('/');
    autoUpdater.setFeedURL({ provider: 'github', owner, repo, private: false });
    autoUpdater.on('update-available', info => {
      const version = semver.valid(info.version);
      const file = info.files?.[0];
      if (!version || !semver.gt(version, this.app.getVersion()) || info.draft ||
          (!autoUpdater.allowPrerelease && (info.prerelease || semver.prerelease(version))) ||
          (info.tag != null && info.tag !== 'v' + version) ||
          (info.files != null && (info.files.length !== 1 || file?.url !== `${ASSET_PREFIX}-${version}-setup-x64.exe` ||
            !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512) || !(file.size > 0 && file.size <= MAX_DOWNLOAD_BYTES)))) {
        this.publish({ status: 'error', version: null, notes: null });
        return;
      }
      this.announce(version, releaseNotes(info.releaseNotes, version), file?.size || 0, true);
    });
    autoUpdater.on('update-not-available', () => this.publish({ status: 'current', version: null, notes: null, ...NO_PROGRESS }));
    autoUpdater.on('download-progress', info => {
      if (this.state.status === 'downloading' && this.approvedVersion === this.state.version) {
        this.publish(progress({ ...info, total: info.total || this.state.total }));
      }
    });
    autoUpdater.on('update-downloaded', info => {
      if (this.state.status === 'downloading' && this.approvedVersion === semver.valid(info.version)) {
        autoUpdater.autoInstallOnAppQuit = true;
        this.publish({ status: 'ready', version: this.approvedVersion, percent: 100, bytesPerSecond: 0 });
      }
    });
    autoUpdater.on('error', () => {
      if (this.state.status === 'checking') this.publish({ status: 'error' });
    });
  }
  async check() {
    if (!this.app.isPackaged || this.installing || this.downloading || this.state.status === 'downloading' || this.state.status === 'ready') return this.snapshot();
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.performCheck().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
  async performCheck() {
    this.publish({ status: 'checking', downloadFailed: false, version: null, notes: null, notesPending: false, ...NO_PROGRESS });
    try {
      if (this.installer) { await this.installer.checkForUpdates(); return this.snapshot(); }
      await fsp.mkdir(this.directory, { recursive: true });
      const handoverFailure = path.join(this.directory, 'handover-status.txt');
      if (fs.existsSync(handoverFailure)) {
        this.store.set('monitorReadyUpdate', null);
        await fsp.unlink(handoverFailure);
        throw new Error('HANDOVER_FAILED');
      }
      const saved = this.store.get('monitorReadyUpdate');
      if (saved?.approved === true && semver.valid(saved.version) && semver.gt(saved.version, this.app.getVersion())) {
        const file = path.join(this.directory, `${saved.version}.exe`);
        if (/^[a-f0-9]{64}$/.test(saved.sha256 || '') && await fileDigest(file).catch(() => null) === saved.sha256) {
          this.ready = { ...saved, file };
          this.publish({ status: 'ready', version: saved.version, percent: 100, notesPending: true });
          this.loadNotes(saved.version);
          return this.snapshot();
        }
      }
      const update = selectPortableUpdate(await readReleases(this.fetchImpl), this.app.getVersion());
      this.candidate = update;
      if (!update) { this.publish({ status: 'current', version: null, percent: 0 }); return this.snapshot(); }
      this.announce(update.version, update.notes, update.size, true);
    } catch { if (this.state.status !== 'ready') this.publish({ status: 'error' }); }
    return this.snapshot();
  }
  async download(version) {
    if (this.inFlight) await this.inFlight;
    if (this.downloading && this.approvedVersion === version) return this.downloading;
    if (!this.app.isPackaged || this.state.status !== 'available' ||
        !version || this.state.version !== version) return this.snapshot();
    this.approvedVersion = version;
    this.publish({ status: 'downloading', percent: 0, transferred: 0, bytesPerSecond: 0, downloadFailed: false });
    this.downloading = this.performDownload(version).finally(() => { this.downloading = null; });
    return this.downloading;
  }
  async performDownload(version) {
    try {
      if (this.installer) {
        await this.installer.downloadUpdate();
      } else {
        const update = this.candidate;
        if (update?.version !== version) throw new Error('STALE_VERSION');
        const file = path.join(this.directory, `${version}.exe`);
        if (await fileDigest(file).catch(() => null) !== update.sha256) {
          await downloadVerified(update, file, this.fetchImpl, values => this.publish(values));
        }
        this.store.set('monitorReadyUpdate', { version, sha256: update.sha256, approved: true });
        this.ready = { ...update, file };
        this.publish({ status: 'ready', percent: 100, bytesPerSecond: 0 });
      }
    } catch {
      this.approvedVersion = null;
      this.publish({ status: 'available', downloadFailed: true, percent: 0, bytesPerSecond: 0, transferred: 0 });
    }
    return this.snapshot();
  }
  async install() {
    if (this.state.status !== 'ready' || this.installing) return false;
    this.installing = true;
    try {
      if (this.portableTarget) {
        if (!this.ready || !path.isAbsolute(this.portableTarget) || path.extname(this.portableTarget).toLowerCase() !== '.exe' ||
            await fileDigest(this.ready.file) !== this.ready.sha256) throw new Error('INVALID_UPDATE');
        const configFile = path.join(this.directory, 'handover.json');
        await fsp.writeFile(configFile, JSON.stringify({ pid: process.pid, parentPid: process.ppid, target: this.portableTarget,
          staged: this.ready.file, sha256: this.ready.sha256 }), { mode: 0o600 });
        const helperFile = path.join(this.directory, 'portable-update.ps1');
        await fsp.writeFile(helperFile, await fsp.readFile(path.join(__dirname, 'portable-update.ps1')), { mode: 0o600 });
        await this.prepareQuit();
        const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
          '-File', helperFile, '-ConfigPath', configFile], { detached: true, windowsHide: true, stdio: 'ignore' });
        await new Promise((resolve, reject) => { helper.once('spawn', resolve); helper.once('error', reject); });
        helper.unref();
        this.app.quit();
      } else {
        await this.prepareQuit();
        this.installer.quitAndInstall(true, true);
      }
      return true;
    } catch { this.installing = false; this.publish({ status: 'error' }); return false; }
  }
  dispose() { this.disposed = true; for (const timer of [this.startTimer, this.checkTimer, this.applyTimer]) clearTimeout(timer); }
}
module.exports = { MonitorUpdater, selectPortableUpdate, downloadVerified, REPOSITORY, RELEASES_API, MAX_DOWNLOAD_BYTES };
