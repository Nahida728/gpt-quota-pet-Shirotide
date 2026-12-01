const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("codexMonitor", {
  readQuota: () => ipcRenderer.invoke("quota:read"),
  rescanCost: () => ipcRenderer.invoke("cost:rescan"),
  readMonitorUpdate: () => ipcRenderer.invoke("monitor-update:read"),
  readAccountProfile: () => ipcRenderer.invoke("account:profile"),
  syncAccountPicture: () => ipcRenderer.invoke("account:picture"),
  readNotifications: () => ipcRenderer.invoke("notifications:read"),
  markNotificationsRead: ids => ipcRenderer.invoke("notifications:mark", ids),
  onNotifications: callback => subscribe("notifications:state", callback),
  downloadMonitorUpdate: version => ipcRenderer.invoke("monitor-update:download", version),
  checkMonitorUpdate: () => ipcRenderer.invoke("monitor-update:check"),
  installMonitorUpdate: () => ipcRenderer.invoke("monitor-update:install"),
  readActiveTaskStatus: () => ipcRenderer.invoke("tasks:active-status"),
  focusCodex: () => ipcRenderer.invoke("codex:focus"),
  openResetSource: url => ipcRenderer.invoke("reset:open-source", url),
  readSettings: () => ipcRenderer.invoke("settings:read"),
  setLanguage: language => ipcRenderer.invoke("settings:language", language),
  setAlwaysOnTop: enabled => ipcRenderer.invoke("settings:alwaysOnTop", enabled),
  setCloseBehavior: value => ipcRenderer.invoke("settings:closeBehavior", value),
  setAppearance: value => ipcRenderer.invoke("settings:appearance", value),
  saveAppearance: (value, opacity) => ipcRenderer.invoke("settings:saveAppearance", value, opacity),
  enterPetMode: () => ipcRenderer.invoke("pet:enter"),
  setPetSettings: value => ipcRenderer.invoke("pet:settings", value),
  onPetSettings: callback => subscribe("pet:settingsChanged", callback),
  readSources: () => ipcRenderer.invoke("sources:read"),
  readPricing: () => ipcRenderer.invoke("pricing:read"),
  openPricingSource: url => ipcRenderer.invoke("pricing:openSource", url),
  readManualUsage: () => ipcRenderer.invoke("manual-usage:read"),
  saveManualUsage: value => ipcRenderer.invoke("manual-usage:save", value),
  changeManualUsage: change => ipcRenderer.invoke("manual-usage:change", change),
  chooseBackground: () => ipcRenderer.invoke("background:choose"),
  saveBackground: (dataUrl, crop) => ipcRenderer.invoke("background:save", dataUrl, crop),
  validateBackground: dataUrl => ipcRenderer.invoke("background:validate", dataUrl),
  readBackgroundSource: () => ipcRenderer.invoke("background:source"),
  setBackgroundOpacity: opacity => ipcRenderer.invoke("background:opacity", opacity),
  clearBackground: () => ipcRenderer.invoke("background:clear"),
  minimize: () => ipcRenderer.send("window:minimize"),
  close: () => ipcRenderer.send("window:close"),
  hide: () => ipcRenderer.send("window:hide"),
  onRefresh: callback => subscribe("quota:refresh", callback),
  onSnapshot: callback => subscribe("quota:snapshot", callback),
  onTasks: callback => subscribe("tasks:snapshot", callback),
  onCheckpoints: callback => subscribe("checkpoints:snapshot", callback),
  onCost: callback => subscribe("cost:snapshot", callback),
  onMonitorUpdate: callback => subscribe("monitor-update:state", callback),
  onAlwaysOnTop: callback => subscribe("settings:alwaysOnTop", callback)
});
