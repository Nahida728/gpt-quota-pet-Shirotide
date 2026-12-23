const params = new URLSearchParams(location.search);
const nowSeconds = Math.floor(Date.now() / 1000);
const creditCount = Number.parseInt(params.get("credits") || "6", 10);
const offline = params.get("offline") === "1";
const updateDetected = params.get("update") === "1";
const updatePending = params.get("pending") === "1";
const updateHistoryEmpty = params.get("history") === "0";
const activeTaskCount = Math.max(0, Number.parseInt(params.get("tasks") || "2", 10) || 0);
const showCompletedTask = params.get("completed") === "1";
const pendingOutcome = [
  "completed",
  "manual-interrupted",
  "abnormal-interrupted"
].includes(params.get("outcome"))
  ? params.get("outcome")
  : "completed";
const previewBackground = params.get("bg") === "1"
  ? `data:image/svg+xml,${encodeURIComponent(`
      <svg xmlns="http://www.w3.org/2000/svg" width="460" height="690">
        <defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#54683b"/><stop offset=".5" stop-color="#275f77"/><stop offset="1" stop-color="#312b78"/></linearGradient></defs>
        <rect width="460" height="690" fill="url(#g)"/>
        <circle cx="85" cy="170" r="120" fill="#d8a741" opacity=".55"/>
        <circle cx="380" cy="520" r="170" fill="#4ba86a" opacity=".48"/>
        <path d="M0 530 Q130 390 250 530 T500 470 V690 H0Z" fill="#253c8f" opacity=".72"/>
      </svg>
    `)}`
  : null;
const tokenStart = new Date();
tokenStart.setDate(tokenStart.getDate() - 19);

const credits = Array.from({ length: creditCount }, (_, index) => ({
  resetType: "codexRateLimits",
  title: "Full reset",
  expiresAt: nowSeconds + (index + 1) * 86_400
}));
const previewReceivedResetHistory = [{
  detectedAt: nowSeconds - 86_400,
  count: 2,
  items: [{
    id: "received-one",
    resetType: "codexRateLimits",
    grantedAt: nowSeconds - 86_400,
    expiresAt: nowSeconds + 86_400,
    title: "Full reset"
  }, {
    id: "received-two",
    resetType: "codexRateLimits",
    grantedAt: nowSeconds - 86_400,
    expiresAt: nowSeconds + 2 * 86_400,
    title: "Full reset"
  }]
}, {
  detectedAt: nowSeconds - 12 * 86_400,
  count: 1,
  items: [{
    id: "received-three",
    resetType: "codexRateLimits",
    grantedAt: nowSeconds - 12 * 86_400,
    expiresAt: nowSeconds - 5 * 86_400,
    title: "Full reset"
  }]
}];
const previewActiveTasks = Array.from({ length: activeTaskCount }, (_, index) => ({
  id: `preview-turn-${index + 1}`,
  taskKind: params.get("context") === "1" ? index === 1 ? "subagent" : "goal" : "task",
  goalStatus: params.get("context") === "1" ? "active" : null,
  goalTokenBudget: 100000,
  goalTokensUsed: 12340,
  projectName: ["codex-quota-monitor", "nahida-website", "release-tools"][index] || `project-${index + 1}`,
  startedAt: nowSeconds - (734 + index * 463),
  elapsedSeconds: 734 + index * 463,
  estimatedCostUsd: 1.2846 + index * 0.739,
  hasUnpricedModels: index === 2,
  partial: false,
  pricingDate: "2026-07-26",
  models: [{
    model: index % 2 ? "gpt-5.6-terra" : "gpt-5.6-sol",
    estimatedCostUsd: 1.2846 + index * 0.739,
    priced: true,
    inputTokens: 438420 + index * 13500,
    cachedInputTokens: 402100 + index * 12100,
    outputTokens: 8280 + index * 710
  }]
}));
const previewCompletedTasks = showCompletedTask ? [{
  id: "preview-completed-turn",
  projectName: "codex-quota-monitor",
  startedAt: nowSeconds - 2_145,
  elapsedSeconds: 2_145,
  completedAt: Date.now() - 2_000,
  estimatedCostUsd: 4.7281,
  hasUnpricedModels: false,
  partial: false,
  outcome: pendingOutcome,
  pricingDate: "2026-07-26",
  models: [{
    model: "gpt-5.6-sol",
    estimatedCostUsd: 4.7281,
    priced: true,
    inputTokens: 1_340_000,
    cachedInputTokens: 1_201_000,
    outputTokens: 18_400
  }]
}] : [];

const snapshot = {
  resetCheckpoints: {
    available: true, sourceUrl: "https://codex-reset.com/", sourceCheckedAt: Date.now(), fetchedAt: Date.now(),
    stale: params.get("stale") === "1", probability24: params.get("stale") === "1" ? null : 15,
    probability48: params.get("stale") === "1" ? null : 28, sampleCount: 32, medianSeconds: 6 * 86400,
    probabilityMode: "source-experimental", forecast: { sampleCount: 8 }, latestAt: nowSeconds - 86400,
    events: Array.from({ length: 12 }, (_, index) => ({ at: nowSeconds - (index + 1) * 5 * 86400, sourceUrl: `https://x.com/thsottiaux/status/21076760728716004${70 + index}` }))
  },
  online: !offline,
  checkedAt: Date.now(),
  lastSuccessfulAt: offline ? Date.now() - 60_000 : Date.now(),
  errorCode: offline ? "NETWORK_ERROR" : null,
  subscription: {
    available: !offline,
    planType: "plus",
    assistedWorkDays: 24,
    activeStart: nowSeconds - 32 * 86_400,
    expiresAt: nowSeconds + 28 * 86_400,
    renewalAt: nowSeconds + 28 * 86_400,
    projected: false,
    sourceCheckedAt: nowSeconds
  },
  clientUpdate: {
    available: true,
    detected: updatePending || updateDetected,
    status: updatePending ? "update-ready" : (updateDetected ? "updated" : "current"),
    pendingUpdate: updatePending,
    pendingVersion: updatePending ? "26.716.1010.0" : null,
    installedUpdateDetected: updateDetected,
    currentVersion: updateDetected ? "26.716.1010.0" : "26.715.2305.0",
    previousVersion: updateDetected ? "26.715.2305.0" : null,
    detectedAt: updateDetected ? Date.now() : null,
    checkedLocally: true,
    history: updateHistoryEmpty ? [] : [
      ...(updateDetected ? [{
        fromVersion: "26.715.2305.0",
        toVersion: "26.716.1010.0",
        detectedAt: Date.now() - 2 * 86_400_000
      }] : []),
      {
        fromVersion: "26.714.3210.0",
        toVersion: "26.715.2305.0",
        detectedAt: Date.now() - 16 * 86_400_000
      }, {
        fromVersion: "26.713.1802.0",
        toVersion: "26.714.3210.0",
        detectedAt: Date.now() - 35 * 86_400_000
      }
    ]
  },
  tokenUsage: {
    available: true,
    cached: offline,
    lifetimeTokens: 671910282,
    totalWorkDays: 24,
    currentStreakDays: 16,
    longestStreakDays: 16,
    peakDailyTokens: 70052553,
    observedAt: Date.now(),
    dailyUsageBuckets: Array.from({ length: 20 }, (_, index) => {
      const date = new Date(tokenStart);
      date.setDate(tokenStart.getDate() + index);
      return {
        startDate: date.toISOString().slice(0, 10),
        tokens: Math.round(8_000_000 + Math.sin(index * .72) * 5_000_000 + index * 520_000)
      };
    })
  },
  tokenCost: {
    available: true,
    cached: false,
    pricingDate: "2026-07-26",
    estimatedCostUsd: 409.369696,
    hasUnpricedModels: true,
    filesScanned: 37,
    scanProgress: { totalFiles: 37, compressedFiles: 31, retainedFiles: 0, pendingFiles: 0 },
    truncated: false,
    observedAt: Date.now(),
    models: [{
      model: "gpt-5.6-sol",
      usageSource: "openai", accountCalibrated: true,
      inputTokens: 454743518,
      cachedInputTokens: 435264512,
      cacheWriteInputTokens: 0,
      outputTokens: 1815517,
      reasoningOutputTokens: 603100,
      requestCount: 3689,
      longContextRequests: 21,
      cacheHitRate: 95.72,
      estimatedCostUsd: 374.507444,
      priced: true,
      pricing: { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 30, vendor: "OpenAI" }
    }, {
      model: "gpt-5.6-terra",
      usageSource: "custom",
      inputTokens: 3974484,
      cachedInputTokens: 3369216,
      cacheWriteInputTokens: 0,
      outputTokens: 30242,
      reasoningOutputTokens: 8200,
      requestCount: 55,
      longContextRequests: 0,
      cacheHitRate: 84.77,
      estimatedCostUsd: 2.809104,
      priced: true,
      pricing: { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 12, vendor: "OpenAI" }
    }, {
      model: "unpriced-preview", usageSource: "openrouter",
      inputTokens: 714873,
      cachedInputTokens: 355001,
      cacheWriteInputTokens: 0,
      outputTokens: 186839,
      reasoningOutputTokens: 0,
      requestCount: 316,
      longContextRequests: 0,
      cacheHitRate: 49.66,
      estimatedCostUsd: null,
      priced: false,
      pricing: null
    }]
  },
  activeTasks: {
    available: true,
    latestTask: params.get("telemetry") === "0" ? null : {
      id: "preview-latest-turn", projectName: "codex-quota-monitor", endedAt: nowSeconds - 60,
      telemetry: { firstTokenMs: 1250, cacheHitRate: 87.6, totalTokens: 1358400, outputTokens: 18400,
        serviceTier: "Fast", reasoningOutputTokens: 10000, intervalCount: 7, rateMode: "assistant-text-intervals",
        textOutputTokens: 3820, textDurationMs: 100000, streamingDurationMs: 100000, streamingDurationKind: "text-intervals",
        peakTokensPerSecond: 92.8, minTokensPerSecond: 11.6, averageTokensPerSecond: 38.2, partial: false }
    },
    tasks: previewActiveTasks,
    count: previewActiveTasks.length,
    truncated: false,
    observedAt: Date.now(),
    pricingDate: "2026-07-26",
    pendingTasks: previewCompletedTasks,
    historyCostPerSecond: previewCompletedTasks.length
      ? previewCompletedTasks[0].estimatedCostUsd / previewCompletedTasks[0].elapsedSeconds : null,
    records: {
      longestElapsedSeconds: 16_269,
      highestEstimatedCostUsd: 27.768285,
      totalTaskCount: 1_089,
      timedTaskCount: 835,
      totalElapsedSeconds: 333_770,
      totalEstimatedCostUsd: 1_319.952693,
      completedTaskCount: 1_028,
      manualInterruptedTaskCount: 49,
      abnormalInterruptedTaskCount: 12,
      historyObservedAt: Date.now(),
      historyTruncated: false
    }
  },
  receivedResetHistory: previewReceivedResetHistory,
  data: offline ? null : {
    planType: "plus",
    weeklyProjection: params.get("fiveHour") === "1" ? { available: true, remainingPercent: 75.4,
      fiveHourDelta: 20, weeklyDelta: 4, fiveResetAt: nowSeconds + 3600,
      weeklyResetAt: previewWeeklySample.weekly.resetsAt } : { available: false, reason: "unavailable" },
    weeklyPace: previewWeeklySample.forecast,
    reserve: params.get("reserve") === "1" ? { remainingPercent: 63, usedPercent: 37, resetsAt: nowSeconds + 6 * 86400 } : null,
    windows: {
      fiveHour: params.get("fiveHour") === "1" ? { remainingPercent: 78, usedPercent: 22, resetsAt: nowSeconds + 3600 } : null,
      weekly: previewWeeklySample.weekly
    },
    resets: {
      availableCount: creditCount,
      items: credits
    },
    events: {
      newReset: {
        detected: params.get("newReset") === "1",
        count: 2,
        history: previewReceivedResetHistory
      },
      manualReset: { detected: false, history: [{ detectedAt: nowSeconds - 3 * 86400, count: 1,
        previousAvailableCount: 7, availableCount: 6, items: [{ resetType: "codexRateLimits" }] }] },
      officialReset: {
        detected: true,
        latestAt: nowSeconds - 7_200,
        history: [{
          detectedAt: nowSeconds - 7_200,
          detectionMode: "weekly-only-five-hour-disabled"
        }]
      }
    }
  }
};

let previewUpdate = { status: "idle", currentVersion: document.documentElement.dataset.previewVersion, revision: 0 };
let previewUpdateListener;
function previewRelease(fields) {
  previewUpdate = { ...previewUpdate, ...fields, revision: previewUpdate.revision + 1 };
  previewUpdateListener?.(previewUpdate);
  return previewUpdate;
}
function previewAnnouncement() {
  return previewRelease({ status: "available", version: "2.3.0", total: 104857600,
    notes: {
      zh: ["按厂商查看模型价格，支持搜索和筛选。","模型卡按来源显示用量。","修复持续推理期间任务偶尔消失的问题。"],
      en: ["Browse and search model prices by provider.","View usage by source.","Keep ongoing tasks visible during persistent reasoning."]
    }
  });
}
window.codexMonitor = {
  readAccountProfile: async () => ({ email: "preview@example.com", avatar: null }),
  syncAccountPicture: async () => ({ email: "preview@example.com", avatar: null }),
  readNotifications: async () => ({ items: [], unread: 0, revision: 0 }),
  onNotifications: () => () => {},
  markNotificationsRead: async () => ({ items: [], unread: 0, revision: 1 }),
  downloadMonitorUpdate: async version => previewRelease({ status: "downloading", version, percent: 35,
    transferred: 36700160, bytesPerSecond: 6291456 }),
  installMonitorUpdate: async () => false,
  readQuota: async () => snapshot,
  readSources: async () => [{name:"default",sessions:2},{name:"work-instance",sessions:1}],
  readPricing: async () => previewWeeklySample.pricing,
  openPricingSource: async () => true,
  setAppearance: async value => value,
  setCloseBehavior: async value => value,
  readMonitorUpdate: async () => params.get("release") === "1" ? previewAnnouncement() : previewUpdate,
  onMonitorUpdate: listener => { previewUpdateListener = listener; return () => { previewUpdateListener = null; }; },
  checkMonitorUpdate: async () => previewAnnouncement(),
  rescanCost: async () => snapshot.tokenCost,
  saveBackground: async dataUrl => ({dataUrl}),
  validateBackground: async () => true,
  readBackgroundSource: async () => previewBackground,
  readActiveTaskStatus: async () => ({
    available: snapshot.activeTasks.available,
    count: snapshot.activeTasks.count,
    observedAt: Date.now()
  }),
  focusCodex: async () => true,
  openResetSource: async () => true,
  readSettings: async () => ({
    monitorVersion: document.documentElement.dataset.previewVersion,
    petSettings: { size: 256, alwaysOnTop: true, bubbles: true, sound: false },
    language: params.get("lang") === "en" ? "en" : "zh",
    alwaysOnTop: true,
    positionLocked: false,
    windowCollapsed: params.get("orb") === "1",
    windowModeAnchor: { x: 358, y: 43 },
    appIconDataUrl: null,
    backgroundDataUrl: previewBackground,
    backgroundOpacity: 0.34
  }),
  setLanguage: async language => language,
  saveAppearance: async (appearance, backgroundOpacity) => ({ appearance, backgroundOpacity }),
  enterPetMode: async () => true,
  setPetSettings: async value => ({ size: 256, alwaysOnTop: true, bubbles: true, sound: false, ...value }),
  onPetSettings: () => () => {},
  setAlwaysOnTop: async enabled => enabled,
  setPositionLocked: async locked => locked,
  setCollapsed: async (collapsed, anchor) => ({ collapsed, anchor }),
  chooseBackground: async () => ({ canceled: true }),
  saveCroppedBackground: async () => ({}),
  setBackgroundOpacity: async opacity => opacity,
  clearBackground: async () => true,
  minimize: () => {},
  hide: () => {},
  updateTransitionSnapshot: () => {},
  onRefresh: () => {},
  onAlwaysOnTop: () => {},
  onWindowModeChanged: () => {},
  onTopDockChanged: () => {},
  notifyTopDockReady: () => {},
  setTopDockEnabled: async enabled => enabled,
  revealTopDock: async () => ({}),
  retractTopDock: async () => ({}),
  confirmTopDockPaint: () => {},
  beginOrbGesture: () => {}
};
