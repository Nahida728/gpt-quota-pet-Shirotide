const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { version: appVersion } = require("../package.json");
const REQUEST_TIMEOUT_MS = 15_000;
const QUOTA_TIMEOUT_MS = 8_000;
const MAX_MESSAGE_LENGTH = 16 * 1024 * 1024;

class AppServerClient {
  constructor({ spawnProcess = spawn, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    this.spawnProcess = spawnProcess;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.process = null;
    this.initialized = false;
  }

  findExecutable() {
    const home = os.homedir();
    const candidates = process.platform === "win32"
      ? [
          path.join(home, ".codex", "plugins", ".plugin-appserver", "codex.exe"),
          path.join(home, ".codex", ".sandbox-bin", "codex.exe")
        ]
      : [
          path.join(home, ".codex", "plugins", ".plugin-appserver", "codex"),
          "codex"
        ];
    return candidates.find(candidate => candidate === "codex" || fs.existsSync(candidate)) || null;
  }

  start() {
    if (this.process && this.initialized) return Promise.resolve();
    if (this.startPromise) return this.startPromise;
    const starting = this.performStart().finally(() => {
      if (this.startPromise === starting) this.startPromise = null;
    });
    this.startPromise = starting;
    return starting;
  }

  async performStart() {
    const executable = this.findExecutable();
    if (!executable) throw new Error("CODEX_NOT_INSTALLED");
    const child = this.spawnProcess(executable, ["app-server", "--stdio"], {
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1" }
    });
    this.process = child;
    this.buffer = "";
    // A pipe may report the same failure through the write callback and an
    // independent 'error' event, even after the next connection has started.
    const fail = error => this.disconnect(child, error);
    const closed = () => fail(new Error("CODEX_APP_SERVER_OFFLINE"));
    child.on("error", fail);
    child.once("exit", closed);
    child.once("close", closed);
    for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe.on("error", fail);
    child.stdin.once("close", closed);
    child.stdout.once("end", closed);
    child.stdout.once("close", closed);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (child === this.process) this.onData(chunk);
    });
    child.stderr.resume();
    try {
      await this.request("initialize", {
        clientInfo: { name: "codex-quota-monitor", title: "Codex Quota Monitor", version: appVersion }
      });
      if (this.process !== child) throw new Error("CODEX_APP_SERVER_OFFLINE");
      this.initialized = true;
    } catch (error) {
      fail(error);
      throw error;
    }
  }

  onData(chunk) {
    this.buffer += chunk;
    if (this.buffer.length > MAX_MESSAGE_LENGTH) {
      this.disconnect(this.process, new Error("CODEX_RESPONSE_TOO_LARGE"));
      return;
    }
    while (true) {
      const newline = this.buffer.indexOf("\n");
      if (newline === -1) break;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      try {
        const message = JSON.parse(line);
        if (message.id === undefined && ["account/rateLimits/updated", "account/updated"].includes(message.method)) {
          this.onChange?.();
        }
        if (message.id !== undefined && this.pending.has(message.id)) {
          const pending = this.pending.get(message.id);
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.error) {
            pending.reject(new Error(message.error.message || message.error.code || "CODEX_REQUEST_FAILED"));
          } else {
            pending.resolve(message.result);
          }
        }
      } catch {
        // Ignore non-protocol output. Tokens and payloads are never logged.
      }
    }
  }

  disconnect(child, error) {
    if (!child || child !== this.process) return;
    this.process = null;
    this.buffer = "";
    this.startPromise = null;
    this.initialized = false;
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    if (child.exitCode == null && child.signalCode == null && !child.killed) {
      try { child.kill(); } catch { /* Already exited. */ }
    }
  }

  request(method, params = {}, timeoutMs = this.timeoutMs) {
    const child = this.process;
    if (!child?.stdin?.writable || child.stdin.destroyed || child.stdin.writableEnded || child.killed) {
      const error = new Error("CODEX_APP_SERVER_OFFLINE");
      this.disconnect(child, error);
      return Promise.reject(error);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const line = JSON.stringify({ method, id, params }) + "\n";
      const timer = setTimeout(() => {
        if (this.pending.has(id)) this.disconnect(child, new Error("CODEX_REQUEST_TIMEOUT"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(line, error => { if (error) this.disconnect(child, error); });
      } catch (error) {
        this.disconnect(child, error);
      }
    });
  }

  async readRateLimits() {
    await this.start();
    const child = this.process;
    try {
      return await this.request("account/rateLimits/read", { supportsLunaReserve: true },
        Math.min(this.timeoutMs, QUOTA_TIMEOUT_MS));
    } catch (error) {
      // A stale session can still answer JSON-RPC while rejecting every quota read.
      // Retire only the child that answered, never a subsequent connection.
      this.disconnect(child, error);
      throw error;
    }
  }
  async readAccount() {
    await this.start();
    return (await this.request("account/read", { refreshToken: false })).account;
  }

  async readTokenUsage() {
    await this.start();
    return this.request("account/usage/read", null);
  }

  dispose() {
    this.disconnect(this.process, new Error("CODEX_APP_SERVER_CLOSED"));
  }
}

module.exports = { AppServerClient };
