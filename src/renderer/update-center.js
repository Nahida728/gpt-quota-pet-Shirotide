"use strict";

window.createUpdateCenter = function createUpdateCenter({ t, language, open, close, bridge }) {
  const byId = id => document.getElementById(id);
  const modal = byId("releaseModal");
  const action = byId("releaseAction");
  const later = byId("releaseLater");
  const check = byId("monitorUpdateCheck");
  const details = byId("monitorUpdateDownload");
  const install = byId("monitorUpdateInstall");
  const seen = new Set();
  let state, restoreFocus, lastContent, pending = false, busy = false;

  function size(bytes) {
    const units = ["B", "KB", "MB", "GB"];
    let n = Math.max(0, Number(bytes) || 0), i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return n.toFixed(i && n < 100 ? 1 : 0) + " " + units[i];
  }

  function show() {
    if (!state?.version || !["available", "downloading", "ready"].includes(state.status)) return;
    if (document.hidden) { pending = true; return; }
    pending = false;
    seen.add(state.version);
    if (!modal.hidden) return;
    restoreFocus = document.activeElement;
    open(modal, later);
  }

  function dismiss() { close(modal, restoreFocus); }

  function paint() {
    if (!state) return;
    const { version, currentVersion, status, percent, total, transferred, bytesPerSecond, downloadFailed } = state;
    const downloading = status === "downloading";
    const ready = status === "ready";
    const available = status === "available";
    const key = {
      available: downloadFailed ? "monitorDownloadFailed" : "monitorUpdateAvailable",
      checking: "monitorUpdateChecking", downloading: "monitorUpdateDownloading", ready: "monitorUpdateReady",
      error: "monitorUpdateError", development: "monitorUpdateDevelopment", current: "monitorUpdateCurrent"
    }[status] || "monitorUpdateIdle";
    const message = t(key, { version: version || currentVersion, percent });
    const label = byId("monitorUpdateStatus");
    if (label.textContent !== message) label.textContent = message;
    label.dataset.state = status;
    check.disabled = busy || downloading || ready || status === "checking" || status === "development";
    details.hidden = !(available || downloading || ready);
    install.hidden = !ready;
    install.disabled = busy;
    byId("monitorTransfer").hidden = byId("releaseProgress").hidden = !downloading;
    if (downloading) {
      const rate = size(bytesPerSecond) + "/s";
      const bytes = size(transferred) + (total ? " / " + size(total) : "");
      byId("releaseSize").textContent = bytes;
      byId("releaseRate").textContent = rate;
      byId("monitorRate").textContent = bytes + "  (" + rate + ")";
      byId("releasePercent").textContent = percent + "%";
      byId("monitorBar").value = byId("releaseBar").value = percent;
    }
    const items = state.notes?.[language()] || [];
    const content = JSON.stringify([version, currentVersion, language(), items, state.notesPending]);
    if (content !== lastContent) {
      lastContent = content;
      byId("releaseTitle").textContent = version ? t("brandName") + " v" + version : t("monitorUpdateTitle");
      byId("releaseFrom").textContent = t("monitorUpdateIdle", { version: currentVersion });
      byId("releaseItems").replaceChildren(...items.map(line => {
        const item = document.createElement("li");
        item.textContent = line;
        return item;
      }));
      byId("releaseEmpty").hidden = items.length > 0;
      byId("releaseEmpty").textContent = t(state.notesPending ? "releaseLoading" : "releaseEmpty");
      modal.querySelector(".release-body").scrollTop = 0;
    }
    const statusLine = byId("releaseStatus");
    const hint = available && !downloadFailed ? t("monitorUpdateHint") : downloading ? "" : message;
    statusLine.hidden = !hint;
    if (statusLine.textContent !== hint) statusLine.textContent = hint;
    statusLine.classList.toggle("is-error", Boolean(downloadFailed) || status === "error");
    later.textContent = t(downloading ? "releaseBackground" : available ? "releaseLater" : "close");
    if (document.activeElement === action && (busy || downloading)) later.focus({ preventScroll: true });
    action.hidden = downloading;
    action.disabled = busy || status === "checking";
    action.querySelector("use").setAttribute("href", ready || !available ? "#icon-refresh" : "#icon-download");
    action.querySelector("span").textContent = ready ? t("monitorUpdateInstall") : !available ? t("monitorUpdateCheck")
      : downloadFailed ? t("releaseRetry") : t("monitorUpdateDownload") + (total ? " (" + size(total) + ")" : "");
  }

  function receive(next) {
    if (!next || next.revision < state?.revision) return;
    state = next;
    paint();
    if (state.status === "available" && state.version && !seen.has(state.version)) show();
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    paint();
    try {
      if (operation === "install") await bridge.installMonitorUpdate();
      else if (operation === "download") receive(await bridge.downloadMonitorUpdate(state.version));
      else {
        receive(await bridge.checkMonitorUpdate());
        if (modal.hidden) show();
      }
    } catch {
      receive({ ...state, status: "error" });
    } finally {
      busy = false;
      paint();
    }
  }

  function start() {
    details.addEventListener("click", show);
    check.addEventListener("click", () => run("check"));
    install.addEventListener("click", () => run("install"));
    action.addEventListener("click", () => run(state.status === "ready" ? "install" :
      state.status === "available" ? "download" : "check"));
    later.addEventListener("click", dismiss);
    byId("releaseClose").addEventListener("click", dismiss);
    modal.addEventListener("click", event => { if (event.target === modal) dismiss(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && pending) show(); });
    const unsubscribe = bridge.onMonitorUpdate?.(receive);
    bridge.readMonitorUpdate?.().then(receive).catch(() => {});
    return unsubscribe;
  }

  return { start, paint, show, dismiss, modal };
};
