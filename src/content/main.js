/**
 * QuestFlow Main-World Engine & In-Page Panel
 * Runs in the page's MAIN world on Discord to discover quests, run automation,
 * auto-enroll/auto-claim, and render a clean native-style panel on Quest pages.
 */
(function () {
  "use strict";

  if (window.__qfMainInjected) return;
  window.__qfMainInjected = true;

  // ---------------------------------------------------------------------------
  // 1. Safe Error Guards & Environment Setup
  // ---------------------------------------------------------------------------
  try {
    const ignoreError = (msg) =>
      typeof msg === "string" &&
      (msg.includes("M_ID") ||
        msg.includes("Sentry successfully disabled") ||
        msg.includes("setAppBadge"));

    window.addEventListener(
      "error",
      (ev) => {
        if (ignoreError(ev?.message || ev?.error?.message)) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      },
      true
    );

    window.addEventListener(
      "unhandledrejection",
      (ev) => {
        const msg = ev?.reason?.message || String(ev?.reason || "");
        if (ignoreError(msg)) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      },
      true
    );

    if (typeof navigator !== "undefined" && typeof navigator.setAppBadge === "function") {
      const origBadge = navigator.setAppBadge.bind(navigator);
      navigator.setAppBadge = function (val) {
        try {
          if (val == null || typeof val !== "number" || Number.isNaN(val) || val < 0) {
            return typeof navigator.clearAppBadge === "function"
              ? navigator.clearAppBadge().catch(() => {})
              : Promise.resolve();
          }
          return origBadge(Math.floor(val)).catch(() => {});
        } catch {
          return Promise.resolve();
        }
      };
    }
  } catch {
    // Non-fatal
  }

  // ---------------------------------------------------------------------------
  // 2. Constants & Shared State
  // ---------------------------------------------------------------------------
  const SUPPORTED_TASKS = [
    "WATCH_VIDEO",
    "WATCH_VIDEO_ON_MOBILE",
    "PLAY_ON_DESKTOP",
    "STREAM_ON_DESKTOP",
    "PLAY_ACTIVITY"
  ];

  const ALL_KNOWN_TASKS = [...SUPPORTED_TASKS, "ACHIEVEMENT_IN_ACTIVITY"];

  const TASK_LABELS = {
    WATCH_VIDEO: "Video",
    WATCH_VIDEO_ON_MOBILE: "Mobile Video",
    PLAY_ON_DESKTOP: "Desktop Play",
    STREAM_ON_DESKTOP: "Stream",
    PLAY_ACTIVITY: "Activity",
    ACHIEVEMENT_IN_ACTIVITY: "Achievement"
  };

  const TAB_ID = Math.random().toString(36).slice(2);
  const TAB_STARTED_AT = Date.now();
  const peers = new Map();

  let isLeader = true;
  let leadershipReady = false;
  let broadcast = null;

  let settings = {
    executionMode: "sequential",
    autoEnroll: false,
    keepAlive: false,
    notifications: true
  };
  let disclaimerAccepted = false;

  // Discord webpack singletons
  let wpCache = null;
  let httpClient = null;
  let dispatcher = null;
  let questStore = null;
  let streamerStore = null;
  let channelStore = null;
  let guildChannelStore = null;
  let userStore = null;

  // Quest & UI state
  const questMap = new Map(); // questId -> normalized quest state
  const rawQuests = new Map(); // questId -> raw quest object
  const runQueue = [];
  let sequentialLoopRunning = false;
  let parallelLoopRunning = false;
  let pauseAllLoops = false;
  let rateLimitUntil = 0;
  let lastFetchAt = 0;
  let isScanning = false;
  let isEnrollingAll = false;
  let snapshotTimer = null;

  let minimized = false;
  try {
    minimized = window.localStorage?.getItem("qf_minimized") === "1";
  } catch {
    minimized = false;
  }

  const uiState = {
    minimized,
    settingsOpen: false,
    search: "",
    filter: "all", // all | active | ready | claimable | done
    sort: "default" // default | expiry | duration | progress
  };

  let dockEl = null;
  let panelEl = null;
  let pillEl = null;
  let lastListSignature = "";
  let toastContainer = null;

  // ---------------------------------------------------------------------------
  // 3. Bridge Communication
  // ---------------------------------------------------------------------------
  function sendToExtension(message, timeoutMs = 8000) {
    return new Promise((resolve) => {
      const requestId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      let settled = false;

      const onMessage = (event) => {
        if (event.source !== window) return;
        const data = event.data;
        if (
          !data ||
          data.source !== "questflow-extension" ||
          data.type !== "qf_runtime_response" ||
          data.requestId !== requestId
        ) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(data.response || null);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        window.removeEventListener("message", onMessage);
        resolve(null);
      }, timeoutMs);

      window.addEventListener("message", onMessage);
      window.postMessage(
        {
          source: "questflow-main",
          type: "qf_runtime_request",
          requestId,
          message
        },
        "*"
      );
    });
  }

  function updateSettingsFromPage(patch) {
    const next = { ...settings, ...patch };
    applySettingsChange(next);
    sendToExtension({ action: "qf_update_settings_from_page", patch }).catch(() => {});
  }

  function notifyUser(title, message, questId) {
    sendToExtension({
      action: "qf_notify",
      title,
      message,
      questId: questId || null
    }).catch(() => {});
  }

  // ---------------------------------------------------------------------------
  // 4. Multi-Tab Leader Election
  // ---------------------------------------------------------------------------
  function recomputeLeader() {
    const now = Date.now();
    for (const [id, info] of peers.entries()) {
      if (now - info.lastSeen > 15000) peers.delete(id);
    }
    const candidates = [
      { tabId: TAB_ID, startedAt: TAB_STARTED_AT },
      ...Array.from(peers.entries()).map(([tabId, info]) => ({
        tabId,
        startedAt: info.startedAt
      }))
    ].sort((a, b) => a.startedAt - b.startedAt || a.tabId.localeCompare(b.tabId));

    const prev = isLeader;
    isLeader = candidates[0].tabId === TAB_ID;
    if (leadershipReady && prev !== isLeader) {
      onLeadershipChanged(isLeader);
    }
  }

  function onLeadershipChanged(leader) {
    if (!leader) {
      pauseAllLoops = true;
      for (const q of questMap.values()) {
        if (q.status === "active") {
          q._runToken = Math.random();
          q.status = "queued";
          q.detail = "Managed by another Discord tab";
        }
      }
      renderPanel();
      return;
    }
    pauseAllLoops = false;
    for (const q of questMap.values()) {
      if (q.status === "active") {
        q._runToken = Math.random();
        q.status = "queued";
        q.detail = "Waiting to resume";
      }
    }
    scheduleExecution();
    renderPanel();
  }

  try {
    broadcast = new BroadcastChannel("questflow_tab_sync");
    const postPeer = (type) =>
      broadcast.postMessage({ type, tabId: TAB_ID, startedAt: TAB_STARTED_AT });
    postPeer("claim");
    broadcast.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || msg.tabId === TAB_ID) return;
      if ((msg.type === "claim" || msg.type === "heartbeat") && Number.isFinite(msg.startedAt)) {
        peers.set(msg.tabId, { startedAt: msg.startedAt, lastSeen: Date.now() });
        recomputeLeader();
        if (msg.type === "claim") postPeer("heartbeat");
      } else if (msg.type === "quest-state" && !isLeader && msg.entry?.id) {
        const existing = questMap.get(msg.entry.id);
        if (existing) {
          Object.assign(existing, msg.entry);
        } else {
          questMap.set(msg.entry.id, { ...msg.entry });
        }
        renderPanel();
        decorateQuestCards();
      }
    };
    setTimeout(() => {
      leadershipReady = true;
      recomputeLeader();
      if (isLeader) scheduleExecution();
    }, 800);
    setInterval(() => {
      postPeer("heartbeat");
      recomputeLeader();
    }, 5000);
  } catch {
    isLeader = true;
    leadershipReady = true;
  }

  // ---------------------------------------------------------------------------
  // 5. Formatting & Safe DOM Helpers
  // ---------------------------------------------------------------------------
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, val] of Object.entries(attrs || {})) {
      if (val === undefined || val === null) continue;
      if (key === "className") {
        node.className = String(val);
      } else if (key === "textContent") {
        node.textContent = String(val);
      } else if (key === "style" && typeof val === "object") {
        for (const [sk, sv] of Object.entries(val)) {
          if (sk.startsWith("--")) node.style.setProperty(sk, String(sv));
          else node.style[sk] = sv;
        }
      } else if (key.startsWith("on") && typeof val === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key === "dataset" && typeof val === "object") {
        for (const [dk, dv] of Object.entries(val)) {
          node.dataset[dk] = String(dv);
        }
      } else if (typeof val === "boolean") {
        if (val) node.setAttribute(key, "");
      } else {
        node.setAttribute(key, String(val));
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(
        typeof child === "string" || typeof child === "number"
          ? document.createTextNode(String(child))
          : child
      );
    }
    return node;
  }

  function svgEl(viewBox, pathD, size = 14) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const paths = Array.isArray(pathD) ? pathD : [pathD];
    for (const d of paths) {
      const p = document.createElementNS(ns, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    }
    return svg;
  }

  function formatDuration(totalSec) {
    const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function formatExpiry(expiresAt) {
    if (!expiresAt) return "";
    const ms = new Date(expiresAt).getTime() - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return "Expired";
    const hours = ms / 3600000;
    if (hours >= 48) return `${Math.ceil(hours / 24)}d left`;
    if (hours >= 1) return `${Math.ceil(hours)}h left`;
    return `${Math.max(1, Math.ceil(ms / 60000))}m left`;
  }

  function isOnQuestRoute() {
    const path = location.pathname || "";
    return path.includes("/quest-home") || path.includes("/quests/");
  }

  function showToast(message, type = "info") {
    if (!toastContainer || !document.body.contains(toastContainer)) {
      toastContainer = el("div", { id: "qf-toast-container", className: "qf-toast-container" });
      (document.body || document.documentElement).appendChild(toastContainer);
    }
    const toast = el(
      "div",
      {
        className: `qf-toast qf-toast-${type}`,
        onclick: () => toast.remove()
      },
      el("span", { className: "qf-toast-dot" }),
      el("span", { className: "qf-toast-text", textContent: message })
    );
    toastContainer.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("is-visible"));
    setTimeout(() => {
      toast.classList.remove("is-visible");
      setTimeout(() => toast.remove(), 220);
    }, 4500);
  }

  // ---------------------------------------------------------------------------
  // 6. Discord Webpack Module Discovery
  // ---------------------------------------------------------------------------
  function isHttpClient(obj) {
    if (!obj || typeof obj !== "object") return false;
    try {
      return (
        typeof obj.get === "function" &&
        typeof obj.post === "function" &&
        typeof obj.intl === "undefined" &&
        typeof obj.Messages === "undefined" &&
        typeof obj.t !== "function" &&
        (typeof obj.put === "function" || typeof obj.patch === "function") &&
        (typeof obj.del === "function" || typeof obj.delete === "function")
      );
    } catch {
      return false;
    }
  }

  function isDispatcher(obj) {
    if (!obj || typeof obj !== "object") return false;
    try {
      const proto = Object.getPrototypeOf(obj);
      return !!proto && proto !== Object.prototype && typeof proto.flushWaitQueue === "function";
    } catch {
      return false;
    }
  }

  function discoverModules(attempt = 0) {
    if (window.__qfRunning) return;
    if (typeof window.webpackChunkdiscord_app === "undefined") {
      setTimeout(() => discoverModules(attempt + 1), attempt < 100 ? 120 : 2000);
      return;
    }

    let req = null;
    try {
      delete window.$;
      req = window.webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r]);
      window.webpackChunkdiscord_app.pop();
    } catch {
      setTimeout(() => discoverModules(attempt + 1), 200);
      return;
    }

    if (!req?.c || Object.keys(req.c).length < 50) {
      setTimeout(() => discoverModules(attempt + 1), 150);
      return;
    }

    wpCache = req.c;
    for (const key in wpCache) {
      const exp = wpCache[key]?.exports;
      if (!exp) continue;

      if (!httpClient) {
        if (isHttpClient(exp.Bo)) httpClient = exp.Bo;
        else if (isHttpClient(exp.HTTP)) httpClient = exp.HTTP;
      }
      if (!dispatcher) {
        if (isDispatcher(exp.h)) dispatcher = exp.h;
        else if (isDispatcher(exp.default)) dispatcher = exp.default;
        else if (isDispatcher(exp.Z)) dispatcher = exp.Z;
        else if (isDispatcher(exp)) dispatcher = exp;
      }

      const candidates = [exp.A, exp.Ay, exp.Z, exp.ZP, exp.default, exp.Bo, exp.h, exp];
      for (const c of candidates) {
        if (!c || typeof c !== "object") continue;
        const proto = Object.getPrototypeOf(c);
        const hasProto = proto && proto !== Object.prototype;

        if (!questStore && hasProto && typeof proto.getQuest === "function") questStore = c;
        if (
          !streamerStore &&
          hasProto &&
          typeof proto.getStreamerActiveStreamMetadata === "function"
        ) {
          streamerStore = c;
        }
        if (
          !channelStore &&
          hasProto &&
          (typeof proto.getAllThreadsForParent === "function" ||
            typeof proto.getSortedPrivateChannels === "function")
        ) {
          channelStore = c;
        }
        if (
          !guildChannelStore &&
          (typeof c.getSFWDefaultChannel === "function" ||
            (hasProto && typeof proto.getSFWDefaultChannel === "function"))
        ) {
          guildChannelStore = c;
        }
        if (!userStore && hasProto && typeof proto.getCurrentUser === "function") {
          userStore = c;
        }
      }

      if (
        httpClient &&
        dispatcher &&
        questStore &&
        streamerStore &&
        channelStore &&
        guildChannelStore &&
        userStore
      ) {
        break;
      }
    }

    if (!httpClient || !dispatcher || !questStore) {
      setTimeout(() => discoverModules(attempt + 1), 500);
      return;
    }

    initEngine();
  }

  // ---------------------------------------------------------------------------
  // 7. Quest Normalization & Sync
  // ---------------------------------------------------------------------------
  function extractRewardInfo(raw) {
    const cfg = raw?.config || raw;
    const rc = cfg?.rewardsConfig || cfg?.rewards_config;
    const rewards = Array.isArray(rc?.rewards) ? rc.rewards : [];
    const first = rewards[0] || null;
    const rewardName =
      first?.messages?.name ||
      first?.messages?.name_with_article ||
      first?.messages?.nameWithArticle ||
      (first?.orb_quantity ? `${first.orb_quantity} Orbs` : "") ||
      "Quest Reward";
    const platforms = Array.isArray(rc?.platforms) && rc.platforms.length ? rc.platforms : [0];
    return {
      rewardName: String(rewardName),
      rewardPlatform: platforms[0] ?? 0
    };
  }

  function normalizeRawQuest(raw) {
    if (!raw || !raw.id) return null;
    const id = String(raw.id);
    const cfg = raw.config || {};
    const taskConfig =
      cfg.taskConfig || cfg.taskConfigV2 || cfg.task_config_v2 || cfg.task_config || raw.task_config_v2 || raw.task_config;
    const tasks = taskConfig?.tasks || {};

    const taskType = ALL_KNOWN_TASKS.find((t) => tasks[t] != null) || Object.keys(tasks)[0] || "UNKNOWN";
    const supported = SUPPORTED_TASKS.includes(taskType);
    const target = Number(tasks[taskType]?.target ?? 0);
    const applicationId =
      tasks[taskType]?.applications?.[0]?.id ||
      cfg.application?.id ||
      cfg.applicationId ||
      raw.application?.id ||
      raw.application_id ||
      null;

    const us = raw.userStatus || raw.user_status || {};
    const enrolledAt = us.enrolledAt || us.enrolled_at || null;
    const completedAt = us.completedAt || us.completed_at || null;
    const claimedAt = us.claimedAt || us.claimed_at || null;
    const progressVal = Number(us.progress?.[taskType]?.value ?? 0);
    const expiresAt = cfg.expiresAt || cfg.expires_at || raw.expires_at || raw.expiresAt || null;

    if (expiresAt) {
      const expMs = new Date(expiresAt).getTime();
      if (Number.isFinite(expMs) && expMs <= Date.now()) return null;
    }

    const title =
      cfg.messages?.questName ||
      cfg.messages?.quest_name ||
      raw.messages?.quest_name ||
      cfg.messages?.gameTitle ||
      cfg.messages?.game_title ||
      `Quest ${id}`;
    const gameTitle =
      cfg.messages?.gameTitle ||
      cfg.messages?.game_title ||
      cfg.application?.name ||
      "Discord";

    const { rewardName, rewardPlatform } = extractRewardInfo(raw);
    const isTaskDone = Boolean(completedAt || (target > 0 && progressVal >= target));
    const isClaimed = Boolean(claimedAt);

    return {
      id,
      title: String(title),
      gameTitle: String(gameTitle),
      taskType,
      taskLabel: TASK_LABELS[taskType] || taskType,
      supported,
      applicationId: applicationId ? String(applicationId) : null,
      expiresAt,
      rewardName,
      rewardPlatform,
      enrolledAt,
      completedAt: isTaskDone ? completedAt || new Date().toISOString() : null,
      claimedAt: isClaimed ? claimedAt : null,
      secondsNeeded: target,
      secondsDone: isTaskDone && target > 0 ? target : Math.floor(progressVal),
      isVideo: Boolean(
        raw.features?.includes?.(44) ||
          taskType === "WATCH_VIDEO" ||
          taskType === "WATCH_VIDEO_ON_MOBILE" ||
          !applicationId
      ),
      trafficMetadataSealed:
        raw.traffic_metadata_sealed || us.traffic_metadata_sealed || null
    };
  }

  async function refreshFromDiscord(force = false) {
    if (!httpClient?.get) return;
    const now = Date.now();
    if (!force && now - lastFetchAt < 15000) return;
    lastFetchAt = now;

    try {
      const res = await httpClient.get({ url: "/quests/@me" });
      const list = res?.body?.quests || (Array.isArray(res?.body) ? res.body : []);
      for (const item of list) {
        if (item?.id) rawQuests.set(String(item.id), item);
      }
    } catch {
      // Fall back to questStore
    }
  }

  function syncQuestsFromStores() {
    const mergedRaw = new Map();

    if (questStore?.quests) {
      for (const [id, q] of questStore.quests.entries()) {
        mergedRaw.set(String(id), q);
      }
    }
    for (const [id, q] of rawQuests.entries()) {
      const existing = mergedRaw.get(id);
      if (!existing) {
        mergedRaw.set(id, q);
      } else {
        // Prefer richer userStatus timestamps
        const exUs = existing.userStatus || existing.user_status || {};
        const qUs = q.userStatus || q.user_status || {};
        if ((qUs.claimed_at || qUs.claimedAt) && !(exUs.claimed_at || exUs.claimedAt)) {
          mergedRaw.set(id, q);
        }
      }
    }

    const seenIds = new Set();

    for (const [id, raw] of mergedRaw.entries()) {
      const norm = normalizeRawQuest(raw);
      if (!norm) continue;
      seenIds.add(id);

      const current = questMap.get(id);
      if (!current) {
        let status = "not_enrolled";
        let detail = "Not enrolled";

        if (!norm.supported) {
          status = "unsupported";
          detail =
            norm.taskType === "ACHIEVEMENT_IN_ACTIVITY"
              ? "Achievement quests require manual play"
              : `Unsupported task (${norm.taskType})`;
        } else if (norm.claimedAt) {
          status = "completed";
          detail = "Reward claimed";
        } else if (norm.completedAt) {
          status = "claimable";
          detail = "Claim manually in Discord";
        } else if (norm.enrolledAt) {
          status = "queued";
          detail = "Queued";
        }

        const entry = {
          ...norm,
          status,
          detail,
          error: null,
          startedAt: null,
          _runToken: 0
        };
        questMap.set(id, entry);
        if (status === "queued" && !runQueue.includes(entry)) {
          runQueue.push(entry);
        }
      } else {
        // Merge store updates without clobbering active runner state
        current.title = norm.title;
        current.gameTitle = norm.gameTitle;
        current.expiresAt = norm.expiresAt;
        current.rewardName = norm.rewardName;
        current.rewardPlatform = norm.rewardPlatform;
        current.trafficMetadataSealed =
          norm.trafficMetadataSealed || current.trafficMetadataSealed;

        if (norm.claimedAt) {
          current.claimedAt = norm.claimedAt;
          current.completedAt = norm.completedAt || current.completedAt;
          current.secondsDone = current.secondsNeeded;
          current.status = "completed";
          current.detail = "Reward claimed";
          current.error = null;
          removeFromQueue(current.id);
        } else if (norm.completedAt && current.status !== "claimable") {
          current.completedAt = norm.completedAt;
          current.secondsDone = current.secondsNeeded;
          current.status = "claimable";
          current.detail = "Claim manually in Discord";
          current.error = null;
          removeFromQueue(current.id);
        } else if (norm.enrolledAt && current.status === "not_enrolled") {
          current.enrolledAt = norm.enrolledAt;
          if (current.supported) {
            current.status = "queued";
            current.detail = "Queued";
            if (!runQueue.includes(current)) runQueue.push(current);
          }
        } else if (!norm.enrolledAt && current.status === "queued") {
          current.status = "not_enrolled";
          current.detail = "Not enrolled";
          removeFromQueue(current.id);
        }

        if (norm.secondsDone > current.secondsDone && current.status !== "active") {
          current.secondsDone = norm.secondsDone;
        }
      }
    }

    for (const id of questMap.keys()) {
      if (!seenIds.has(id)) {
        removeFromQueue(id);
        questMap.delete(id);
      }
    }
  }

  function removeFromQueue(questId) {
    const idx = runQueue.findIndex((q) => q.id === questId);
    if (idx !== -1) runQueue.splice(idx, 1);
  }

  function broadcastQuestEntry(entry) {
    if (isLeader && broadcast) {
      broadcast.postMessage({
        type: "quest-state",
        tabId: TAB_ID,
        entry: {
          id: entry.id,
          status: entry.status,
          detail: entry.detail,
          error: entry.error,
          secondsDone: entry.secondsDone,
          secondsNeeded: entry.secondsNeeded,
          completedAt: entry.completedAt,
          claimedAt: entry.claimedAt
        }
      });
    }
  }

  function scheduleSnapshotSync() {
    if (snapshotTimer) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      const list = Array.from(questMap.values());
      const active = list.filter((q) => q.status === "active").length;
      const queued = list.filter((q) => q.status === "queued").length;
      const claimable = list.filter((q) => q.status === "claimable").length;
      const completed = list.filter((q) => q.status === "completed").length;

      let doneSec = 0;
      let totalSec = 0;
      for (const q of list) {
        if (!q.supported || q.status === "not_enrolled") continue;
        if (q.secondsNeeded > 0) {
          totalSec += q.secondsNeeded;
          doneSec +=
            q.status === "completed" || q.status === "claimable"
              ? q.secondsNeeded
              : Math.min(q.secondsDone, q.secondsNeeded);
        }
      }

      const percentage = totalSec > 0 ? Math.round((doneSec / totalSec) * 100) : 0;
      const snapshot = {
        updatedAt: Date.now(),
        userId: userStore?.getCurrentUser?.()?.id || null,
        summary: {
          total: list.length,
          active,
          queued,
          claimable,
          completed,
          percentage
        },
        quests: list.map((q) => ({
          id: q.id,
          title: q.title,
          gameTitle: q.gameTitle,
          taskLabel: q.taskLabel,
          rewardName: q.rewardName,
          expiresAt: q.expiresAt,
          status: q.status,
          detail: q.detail,
          error: q.error,
          secondsDone: q.secondsDone,
          secondsNeeded: q.secondsNeeded
        }))
      };

      sendToExtension({ action: "qf_sync_snapshot", snapshot }).catch(() => {});
    }, 350);
  }

  function updateEntry(entry, patch) {
    const prevStatus = entry.status;
    Object.assign(entry, patch);
    broadcastQuestEntry(entry);
    scheduleSnapshotSync();

    if (prevStatus !== entry.status) {
      renderPanel();
      decorateQuestCards();
      if (entry.status === "claimable") {
        showToast(`Quest finished: ${entry.title}. Claim manually in Discord.`, "success");
        notifyUser(
          "Quest Completed",
          `${entry.title} finished. Open Discord Quests to claim your reward.`,
          entry.id
        );
      } else if (entry.status === "completed" && prevStatus === "claimable") {
        showToast(`Reward claimed: ${entry.rewardName}`, "success");
      }
    } else {
      patchEntryDom(entry);
    }
  }

  // ---------------------------------------------------------------------------
  // 8. Enrollment, Claiming & Task Execution
  // ---------------------------------------------------------------------------
  function sleepAbortable(ms, entry, token) {
    return new Promise((resolve) => {
      let elapsed = 0;
      const timer = setInterval(() => {
        elapsed += 400;
        if (entry.status !== "active" || entry._runToken !== token || elapsed >= ms) {
          clearInterval(timer);
          resolve();
        }
      }, 400);
    });
  }

  async function postDiscord(entry, url, body, stepName, retryCount = 0) {
    const res = await httpClient.post({ url, body });
    if (!res) throw new Error(`${stepName}: empty response`);

    if (res.status === 429) {
      const retryMs = (Number(res.body?.retry_after) || 30) * 1000;
      if (retryCount >= 4) throw new Error(`${stepName}: rate limited`);
      if (entry) {
        updateEntry(entry, {
          detail: `Rate limited, waiting ${Math.ceil(retryMs / 1000)}s`
        });
        await sleepAbortable(retryMs + 1000, entry, entry._runToken);
        if (entry.status !== "active") throw new Error("Aborted");
      } else {
        await new Promise((r) => setTimeout(r, retryMs + 1000));
      }
      return postDiscord(entry, url, body, stepName, retryCount + 1);
    }

    if (!res.ok) {
      const err = new Error(res.body?.message || `HTTP ${res.status}`);
      err.httpStatus = res.status;
      err.discordCode = res.body?.code;
      throw err;
    }

    return res;
  }

  async function enrollQuest(entry) {
    if (!disclaimerAccepted) {
      showToast("Acknowledge the risk warning first.", "warning");
      return { ok: false, error: "Disclaimer not accepted" };
    }
    if (!entry || entry.enrolledAt) return { ok: true };
    if (Date.now() < rateLimitUntil) {
      const waitSec = Math.ceil((rateLimitUntil - Date.now()) / 1000);
      return { ok: false, rateLimited: true, waitSec };
    }

    const body = {
      location: entry.isVideo ? 12 : 11,
      is_targeted: false,
      metadata_sealed: null,
      ...(entry.trafficMetadataSealed
        ? { traffic_metadata_sealed: entry.trafficMetadataSealed }
        : {})
    };

    try {
      const res = await httpClient.post({
        url: `/quests/${entry.id}/enroll`,
        body
      });
      if (res?.status === 429 || res?.body?.retry_after) {
        const retrySec = Number(res.body?.retry_after || 60);
        rateLimitUntil = Date.now() + retrySec * 1000;
        return { ok: false, rateLimited: true, waitSec: retrySec };
      }
      if (res?.ok || res?.status === 200 || res?.status === 204) {
        const us = res.body?.user_status || res.body || {};
        entry.enrolledAt = us.enrolled_at || us.enrolledAt || new Date().toISOString();
        if (entry.supported) {
          updateEntry(entry, { status: "queued", detail: "Queued", error: null });
          if (!runQueue.includes(entry)) runQueue.push(entry);
          scheduleExecution();
        } else {
          updateEntry(entry, {
            status: "unsupported",
            detail: "Achievement quests require manual play"
          });
        }
        return { ok: true };
      }
      return { ok: false, error: res?.body?.message || `HTTP ${res?.status || "error"}` };
    } catch (err) {
      if (err?.status === 429 || err?.body?.retry_after) {
        const retrySec = Number(err.body?.retry_after || 60);
        rateLimitUntil = Date.now() + retrySec * 1000;
        return { ok: false, rateLimited: true, waitSec: retrySec };
      }
      return { ok: false, error: err?.message || "Enrollment failed" };
    }
  }

  async function enrollAllQuests() {
    if (!disclaimerAccepted) {
      showToast("Acknowledge the risk warning first.", "warning");
      return;
    }
    if (isEnrollingAll) return;
    isEnrollingAll = true;
    renderPanel();

    try {
      const targets = Array.from(questMap.values()).filter(
        (q) => q.status === "not_enrolled" && q.supported
      );
      if (!targets.length) {
        showToast("No unenrolled supported quests found.", "info");
        return;
      }

      let count = 0;
      for (const q of targets) {
        const res = await enrollQuest(q);
        if (res.ok) {
          count += 1;
        } else if (res.rateLimited) {
          showToast(`Rate limited by Discord (${res.waitSec}s cooldown).`, "warning");
          break;
        }
        await new Promise((r) => setTimeout(r, 1100));
      }
      if (count > 0) {
        showToast(`Enrolled in ${count} quest${count === 1 ? "" : "s"}.`, "success");
      }
    } finally {
      isEnrollingAll = false;
      renderPanel();
    }
  }

  async function runQuest(entry) {
    const token = Math.random();
    entry._runToken = token;
    const isAborted = () => entry.status !== "active" || entry._runToken !== token;

    const target = entry.secondsNeeded;
    let progress = entry.secondsDone || 0;
    let tickTimer = null;

    const startTicker = (baseSec) => {
      if (tickTimer) clearInterval(tickTimer);
      let cur = baseSec;
      entry.secondsDone = cur;
      tickTimer = setInterval(() => {
        if (isAborted() || (target > 0 && cur >= target)) {
          clearInterval(tickTimer);
          return;
        }
        cur += 1;
        entry.secondsDone = cur;
        patchEntryDom(entry);
      }, 1000);
    };

    const stopTicker = () => {
      if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
    };

    try {
      if (
        entry.taskType === "WATCH_VIDEO" ||
        entry.taskType === "WATCH_VIDEO_ON_MOBILE"
      ) {
        const enrolledMs = new Date(entry.enrolledAt || Date.now()).getTime();
        let serverDone = false;

        for (;;) {
          if (isAborted()) return;
          const allowedElapsed = Math.floor((Date.now() - enrolledMs) / 1000) + 10 - progress;
          const nextTimestamp = progress + 7;

          if (allowedElapsed >= 7) {
            try {
              const res = await postDiscord(
                entry,
                `/quests/${entry.id}/video-progress`,
                { timestamp: Math.min(target, nextTimestamp + Math.random()) },
                "video-progress"
              );
              serverDone = res.body?.completed_at != null;
              progress = Math.max(progress, Math.min(target, nextTimestamp));
              entry.secondsDone = progress;
              startTicker(progress);
              updateEntry(entry, {
                detail: `Watching (${formatDuration(progress)} / ${formatDuration(target)})`
              });
            } catch (err) {
              if (err?.discordCode === 260005) {
                serverDone = true;
                break;
              }
              throw err;
            }
          }

          if (nextTimestamp >= target || serverDone) break;
          await sleepAbortable(1000, entry, token);
        }

        stopTicker();
        if (!serverDone) {
          try {
            await postDiscord(
              entry,
              `/quests/${entry.id}/video-progress`,
              { timestamp: target },
              "video-progress-final"
            );
          } catch (err) {
            if (err?.discordCode !== 260005) throw err;
          }
        }
      } else if (entry.taskType === "PLAY_ON_DESKTOP") {
        if (!entry.applicationId) throw new Error("Missing application ID");
        startTicker(progress);

        for (;;) {
          if (isAborted()) return;
          const res = await postDiscord(
            entry,
            `/quests/${entry.id}/heartbeat`,
            { application_id: entry.applicationId, terminal: false },
            "desktop-heartbeat"
          );
          const us = res.body?.user_status || res.body || {};
          const serverVal = us?.progress?.PLAY_ON_DESKTOP?.value;
          if (typeof serverVal === "number") {
            progress = Math.max(progress, Math.floor(serverVal));
          }
          entry.secondsDone = progress;
          startTicker(progress);
          updateEntry(entry, {
            detail: `Playing (${formatDuration(progress)} / ${formatDuration(target)})`
          });

          if (us?.completed_at != null || us?.completedAt != null || progress >= target) {
            await postDiscord(
              entry,
              `/quests/${entry.id}/heartbeat`,
              { application_id: entry.applicationId, terminal: true },
              "desktop-heartbeat-final"
            );
            break;
          }
          await sleepAbortable(60000, entry, token);
        }
      } else if (entry.taskType === "STREAM_ON_DESKTOP") {
        if (!entry.applicationId) throw new Error("Missing application ID");
        const fakePid = Math.floor(Math.random() * 30000) + 1000;
        const origGetMeta = streamerStore.getStreamerActiveStreamMetadata;

        await new Promise((resolve, reject) => {
          let finished = false;
          streamerStore.getStreamerActiveStreamMetadata = () => ({
            id: entry.applicationId,
            pid: fakePid,
            sourceName: null
          });

          let inactivityTimer = setTimeout(() => {
            cleanup();
            reject(new Error("Join a voice channel and start a stream to progress."));
          }, 90000);

          const abortPoll = setInterval(() => {
            if (isAborted()) {
              cleanup();
              resolve();
            }
          }, 500);

          const onHeartbeat = (ev) => {
            if (isAborted()) {
              cleanup();
              resolve();
              return;
            }
            clearTimeout(inactivityTimer);
            inactivityTimer = setTimeout(() => {
              cleanup();
              reject(new Error("Stream interrupted. Rejoin voice and resume stream."));
            }, 90000);

            const val = Number(
              ev?.userStatus?.progress?.STREAM_ON_DESKTOP?.value ??
                ev?.userStatus?.streamProgressSeconds ??
                progress
            );
            progress = Math.max(progress, Math.floor(val));
            entry.secondsDone = progress;
            startTicker(progress);
            updateEntry(entry, {
              detail: `Streaming (${formatDuration(progress)} / ${formatDuration(target)})`
            });

            if (progress >= target) {
              cleanup();
              resolve();
            }
          };

          const cleanup = () => {
            if (finished) return;
            finished = true;
            clearTimeout(inactivityTimer);
            clearInterval(abortPoll);
            streamerStore.getStreamerActiveStreamMetadata = origGetMeta;
            dispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", onHeartbeat);
          };

          dispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", onHeartbeat);
          startTicker(progress);
          updateEntry(entry, {
            detail: "Waiting for active voice stream..."
          });
        });
      } else if (entry.taskType === "PLAY_ACTIVITY") {
        const channelId =
          channelStore?.getSortedPrivateChannels?.()?.[0]?.id ??
          Object.values(guildChannelStore?.getAllGuilds?.() || {}).find(
            (g) => g && Array.isArray(g.VOCAL) && g.VOCAL.length > 0
          )?.VOCAL?.[0]?.channel?.id;

        if (!channelId) {
          throw new Error("No voice channel found for Activity heartbeat.");
        }

        const streamKey = `call:${channelId}:1`;
        startTicker(progress);

        for (;;) {
          if (isAborted()) return;
          const res = await postDiscord(
            entry,
            `/quests/${entry.id}/heartbeat`,
            { stream_key: streamKey, terminal: false },
            "activity-heartbeat"
          );
          const us = res.body?.user_status || res.body || {};
          const serverVal = us?.progress?.PLAY_ACTIVITY?.value;
          if (typeof serverVal === "number") {
            progress = Math.max(progress, Math.floor(serverVal));
          }
          entry.secondsDone = progress;
          startTicker(progress);
          updateEntry(entry, {
            detail: `In Activity (${formatDuration(progress)} / ${formatDuration(target)})`
          });

          if (us?.completed_at != null || us?.completedAt != null || progress >= target) {
            await postDiscord(
              entry,
              `/quests/${entry.id}/heartbeat`,
              { stream_key: streamKey, terminal: true },
              "activity-heartbeat-final"
            );
            break;
          }
          await sleepAbortable(20000, entry, token);
        }
      } else {
        throw new Error(`Unsupported task type: ${entry.taskType}`);
      }

      if (isAborted()) return;
      stopTicker();
      updateEntry(entry, {
        secondsDone: target,
        completedAt: new Date().toISOString(),
        status: "claimable",
        detail: "Claim manually in Discord",
        error: null
      });
    } catch (err) {
      stopTicker();
      if (!isAborted()) {
        updateEntry(entry, {
          status: "failed",
          error: err?.message || String(err),
          detail: err?.message || "Automation failed"
        });
      }
    } finally {
      stopTicker();
    }
  }

  // ---------------------------------------------------------------------------
  // 9. Scheduler (Sequential vs Parallel)
  // ---------------------------------------------------------------------------
  async function runSequentialLoop() {
    if (sequentialLoopRunning || !leadershipReady || !isLeader) return;
    sequentialLoopRunning = true;
    try {
      while (
        settings.executionMode === "sequential" &&
        !pauseAllLoops &&
        leadershipReady &&
        isLeader
      ) {
        for (const q of questMap.values()) {
          if (q.status === "queued" && q.supported && !runQueue.includes(q)) {
            runQueue.push(q);
          }
        }
        if (runQueue.length === 0) break;

        const hasActive = Array.from(questMap.values()).some((q) => q.status === "active");
        if (hasActive) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }

        const next = runQueue.shift();
        if (!next || next.status !== "queued") continue;

        updateEntry(next, {
          status: "active",
          startedAt: Date.now(),
          detail: `Starting ${next.taskLabel}...`
        });
        await runQuest(next);
        await new Promise((r) => setTimeout(r, 800));
      }
    } finally {
      sequentialLoopRunning = false;
    }
  }

  async function runParallelLoop() {
    if (parallelLoopRunning || !leadershipReady || !isLeader) return;
    parallelLoopRunning = true;
    try {
      while (
        settings.executionMode === "parallel" &&
        !pauseAllLoops &&
        leadershipReady &&
        isLeader
      ) {
        const queued = Array.from(questMap.values()).filter(
          (q) => q.status === "queued" && q.supported
        );
        if (queued.length === 0) break;

        for (const q of queued) {
          if (settings.executionMode !== "parallel" || pauseAllLoops) break;
          if (q.status !== "queued") continue;
          updateEntry(q, {
            status: "active",
            startedAt: Date.now(),
            detail: `Starting ${q.taskLabel}...`
          });
          runQuest(q).catch(() => {});
          await new Promise((r) => setTimeout(r, 1000));
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    } finally {
      parallelLoopRunning = false;
    }
  }

  function scheduleExecution() {
    if (!disclaimerAccepted || !leadershipReady || !isLeader || pauseAllLoops) return;
    if (settings.executionMode === "sequential") {
      runSequentialLoop();
    } else {
      runParallelLoop();
    }
  }

  async function refreshQuestsAndRender(forceList = true) {
    if (isScanning) {
      scheduleExecution();
      renderPanel(forceList);
      return;
    }
    isScanning = true;
    renderPanel(false);
    try {
      await refreshFromDiscord(true);
      syncQuestsFromStores();
      decorateQuestCards();
      scheduleSnapshotSync();
      renderPanel(forceList);
    } finally {
      isScanning = false;
      if (disclaimerAccepted) {
        await maybeAutoEnroll();
        scheduleExecution();
      }
      renderPanel(forceList);
    }
  }

  function applySettingsChange(nextSettings) {
    const prevMode = settings.executionMode;
    settings = { ...settings, ...nextSettings };

    if (prevMode !== settings.executionMode) {
      if (isLeader && settings.executionMode === "sequential") {
        const actives = Array.from(questMap.values()).filter((q) => q.status === "active");
        for (const extra of actives.slice(1)) {
          extra._runToken = Math.random();
          updateEntry(extra, { status: "queued", detail: "Queued" });
          if (!runQueue.includes(extra)) runQueue.unshift(extra);
        }
      }
      renderPanel(true);
      if (isLeader) {
        scheduleExecution();
        refreshQuestsAndRender(true);
        return;
      }
    }

    if (settings.autoEnroll && isLeader && disclaimerAccepted) {
      maybeAutoEnroll();
    }
    renderPanel(false);
  }

  async function maybeAutoEnroll() {
    if (!disclaimerAccepted || !isLeader) return;
    if (settings.autoEnroll && !isEnrollingAll && Date.now() >= rateLimitUntil) {
      const unenrolled = Array.from(questMap.values()).filter(
        (q) => q.status === "not_enrolled" && q.supported
      );
      if (unenrolled.length > 0) {
        await enrollAllQuests();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 10. Clean In-Page Panel UI & Native Card Badges
  // ---------------------------------------------------------------------------
  function getFilteredQuests() {
    const query = uiState.search.trim().toLowerCase();
    let list = Array.from(questMap.values());

    if (uiState.filter === "active") {
      list = list.filter((q) => q.status === "active" || q.status === "queued" || q.status === "paused");
    } else if (uiState.filter === "ready") {
      list = list.filter((q) => q.status === "not_enrolled");
    } else if (uiState.filter === "claimable") {
      list = list.filter((q) => q.status === "claimable");
    } else if (uiState.filter === "done") {
      list = list.filter((q) => q.status === "completed");
    }

    if (query) {
      list = list.filter(
        (q) =>
          q.title.toLowerCase().includes(query) ||
          q.gameTitle.toLowerCase().includes(query) ||
          q.rewardName.toLowerCase().includes(query) ||
          q.taskLabel.toLowerCase().includes(query)
      );
    }

    if (uiState.sort === "expiry") {
      list.sort((a, b) => {
        const ta = a.expiresAt ? new Date(a.expiresAt).getTime() : Infinity;
        const tb = b.expiresAt ? new Date(b.expiresAt).getTime() : Infinity;
        return ta - tb;
      });
    } else if (uiState.sort === "duration") {
      list.sort((a, b) => (a.secondsNeeded || 0) - (b.secondsNeeded || 0));
    } else if (uiState.sort === "progress") {
      const pct = (q) =>
        q.secondsNeeded > 0 ? Math.min(1, q.secondsDone / q.secondsNeeded) : 0;
      list.sort((a, b) => pct(b) - pct(a));
    } else {
      const rank = {
        active: 0,
        claimable: 1,
        queued: 2,
        paused: 3,
        failed: 4,
        not_enrolled: 5,
        completed: 6,
        unsupported: 7
      };
      list.sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
    }

    return list;
  }

  function patchEntryDom(entry) {
    if (!panelEl) return;
    const row = panelEl.querySelector(`.qf-item[data-quest-id="${CSS.escape(entry.id)}"]`);
    if (!row) return;

    const pct =
      entry.status === "completed" || entry.status === "claimable"
        ? 100
        : entry.secondsNeeded > 0
          ? Math.min(100, Math.round((entry.secondsDone / entry.secondsNeeded) * 100))
          : 0;

    const detailNode = row.querySelector(".qf-item-detail");
    const nextDetail = entry.error || entry.detail || "";
    if (detailNode && detailNode.textContent !== nextDetail) {
      detailNode.textContent = nextDetail;
      detailNode.title = nextDetail;
    }

    const pctNode = row.querySelector(".qf-item-pct");
    const nextPct = `${pct}%`;
    if (pctNode && pctNode.textContent !== nextPct) {
      pctNode.textContent = nextPct;
    }

    const barNode = row.querySelector(".qf-item-bar-fill");
    if (barNode) barNode.style.transform = `scaleX(${pct / 100})`;

    updateHeaderMeta();
  }

  function updateHeaderMeta() {
    const list = Array.from(questMap.values());
    const activeCount = list.filter((q) => q.status === "active").length;
    const claimableCount = list.filter((q) => q.status === "claimable").length;

    let text = `${list.length} quests`;
    let tone = "idle";
    if (activeCount > 0) {
      text = `${activeCount} running`;
      tone = "active";
    } else if (claimableCount > 0) {
      text = `${claimableCount} claimable`;
      tone = "claimable";
    }

    if (panelEl) {
      const meta = panelEl.querySelector(".qf-header-meta");
      if (meta) {
        meta.textContent = text;
        meta.dataset.tone = tone;
      }
    }
    if (pillEl) {
      const pillMeta = pillEl.querySelector(".qf-pill-meta");
      const pillDot = pillEl.querySelector(".qf-pill-dot");
      if (pillMeta) pillMeta.textContent = text;
      if (pillDot) pillDot.dataset.tone = tone;
    }
  }

  function buildToggleRow(label, sublabel, checked, onChange) {
    const input = el("input", {
      type: "checkbox",
      className: "qf-switch-input",
      checked: checked || undefined,
      onchange: (e) => onChange(Boolean(e.target.checked))
    });
    return el(
      "label",
      { className: "qf-setting-row" },
      el(
        "div",
        { className: "qf-setting-copy" },
        el("span", { className: "qf-setting-label", textContent: label }),
        sublabel ? el("span", { className: "qf-setting-sub", textContent: sublabel }) : null
      ),
      el("span", { className: "qf-switch" }, input, el("span", { className: "qf-switch-track" }))
    );
  }

  function buildQuestActionButton(q) {
    if (q.status === "not_enrolled" && q.supported) {
      return el("button", {
        type: "button",
        className: "qf-btn qf-btn-subtle",
        textContent: "Enroll",
        onclick: async (e) => {
          e.stopPropagation();
          await enrollQuest(q);
        }
      });
    }
    if (q.status === "active" || q.status === "queued") {
      return el("button", {
        type: "button",
        className: "qf-btn qf-btn-ghost",
        textContent: "Pause",
        onclick: (e) => {
          e.stopPropagation();
          q._runToken = Math.random();
          removeFromQueue(q.id);
          updateEntry(q, { status: "paused", detail: "Paused" });
        }
      });
    }
    if (q.status === "paused" || q.status === "failed") {
      return el("button", {
        type: "button",
        className: "qf-btn qf-btn-subtle",
        textContent: q.status === "failed" ? "Retry" : "Resume",
        onclick: (e) => {
          e.stopPropagation();
          updateEntry(q, { status: "queued", detail: "Queued", error: null });
          if (!runQueue.includes(q)) runQueue.push(q);
          scheduleExecution();
        }
      });
    }
    if (q.status === "claimable") {
      return el("button", {
        type: "button",
        className: "qf-btn qf-btn-primary",
        textContent: "Claim",
        title: "Open quest in Discord to complete CAPTCHA and claim",
        onclick: (e) => {
          e.stopPropagation();
          window.open(`https://${location.host}/quests/${q.id}`, "_self");
        }
      });
    }
    return null;
  }

  function setMinimized(next) {
    uiState.minimized = Boolean(next);
    try {
      window.localStorage?.setItem("qf_minimized", uiState.minimized ? "1" : "0");
    } catch {
      // Ignore storage errors
    }
    if (dockEl) {
      dockEl.dataset.minimized = uiState.minimized ? "true" : "false";
    }
    if (!uiState.minimized) {
      renderPanel(true);
    } else {
      updateHeaderMeta();
    }
  }

  function ensurePanel() {
    if (dockEl && document.body.contains(dockEl)) return panelEl;
    if (!document.body) return null;

    const searchInput = el("input", {
      type: "text",
      className: "qf-search-input",
      placeholder: "Filter quests or rewards...",
      value: uiState.search,
      oninput: (e) => {
        uiState.search = e.target.value;
        renderQuestList(true);
      }
    });

    const sortSelect = el(
      "select",
      {
        className: "qf-sort-select",
        title: "Sort quests",
        onchange: (e) => {
          uiState.sort = e.target.value;
          renderQuestList(true);
        }
      },
      el("option", { value: "default", textContent: "Default" }),
      el("option", { value: "expiry", textContent: "Expiring soon" }),
      el("option", { value: "duration", textContent: "Shortest" }),
      el("option", { value: "progress", textContent: "Progress" })
    );

    const pill = el(
      "button",
      {
        type: "button",
        className: "qf-pill",
        title: "Open QuestFlow",
        onclick: () => setMinimized(false)
      },
      el("span", { className: "qf-pill-dot", dataset: { tone: "idle" } }),
      el("span", { className: "qf-pill-brand", textContent: "QuestFlow" }),
      el("span", { className: "qf-pill-sep", textContent: "·" }),
      el("span", { className: "qf-pill-meta", textContent: "0 quests" })
    );

    const panel = el(
      "aside",
      { id: "questflow-panel", className: "qf-panel" },
      el(
        "div",
        { className: "qf-header" },
        el(
          "div",
          { className: "qf-header-main" },
          el("span", { className: "qf-brand", textContent: "QuestFlow" }),
          el("span", { className: "qf-header-meta", textContent: "0 quests" })
        ),
        el(
          "div",
          { className: "qf-header-actions" },
          el(
            "button",
            {
              type: "button",
              className: "qf-icon-btn qf-refresh-btn",
              title: "Refresh quests",
              onclick: async (e) => {
                e.stopPropagation();
                await refreshQuestsAndRender(true);
              }
            },
            svgEl("0 0 24 24", [
              "M21 12a9 9 0 1 1-2.64-6.36",
              "M21 3v6h-6"
            ])
          ),
          el(
            "button",
            {
              type: "button",
              className: "qf-icon-btn qf-settings-btn",
              title: "Settings",
              onclick: (e) => {
                e.stopPropagation();
                uiState.settingsOpen = !uiState.settingsOpen;
                renderSettingsDrawer();
              }
            },
            svgEl("0 0 24 24", [
              "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
              "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
            ])
          ),
          el(
            "button",
            {
              type: "button",
              className: "qf-icon-btn qf-minimize-btn",
              title: "Minimize",
              onclick: (e) => {
                e.stopPropagation();
                setMinimized(true);
              }
            },
            svgEl("0 0 24 24", "M5 12h14")
          )
        )
      ),
      el(
        "div",
        { className: "qf-body" },
        el(
          "div",
          { className: "qf-disclaimer", hidden: true },
          el(
            "div",
            { className: "qf-disclaimer-card" },
            el("div", { className: "qf-disclaimer-title", textContent: "Use at Your Own Risk" }),
            el("p", {
              className: "qf-disclaimer-copy",
              textContent:
                "Discord prohibits automated quest progression and actively bans accounts detected using auto-questers. By continuing, you accept full responsibility for any account action."
            }),
            el("p", {
              className: "qf-disclaimer-note",
              textContent:
                "Reward claiming is manual because Discord requires CAPTCHA verification."
            }),
            el("button", {
              type: "button",
              className: "qf-btn qf-btn-primary qf-disclaimer-btn",
              textContent: "I Understand, Continue",
              onclick: async () => {
                const res = await sendToExtension({ action: "qf_accept_disclaimer" });
                if (res?.ok) {
                  disclaimerAccepted = true;
                  renderPanel(true);
                  await maybeAutoEnroll();
                  scheduleExecution();
                }
              }
            })
          )
        ),
        el(
          "div",
          { className: "qf-settings-drawer" },
          el("div", { className: "qf-settings-inner" })
        ),
        el(
          "div",
          { className: "qf-toolbar" },
          el("div", { className: "qf-action-strip" }),
          el("div", { className: "qf-search-row" }, searchInput, sortSelect),
          el("div", { className: "qf-filter-tabs" })
        ),
        el("div", { className: "qf-list" }),
        el(
          "div",
          { className: "qf-footer" },
          el("span", {
            className: "qf-footer-note",
            textContent: isLeader ? "Local · Active tab" : "Synced from primary Discord tab"
          }),
          el(
            "span",
            { className: "qf-footer-credit" },
            "Made by ",
            el("a", {
              href: "https://github.com/ProWiddan",
              target: "_blank",
              rel: "noopener noreferrer",
              className: "qf-footer-link",
              textContent: "ProWiddan"
            })
          )
        )
      )
    );

    const dock = el(
      "div",
      {
        id: "questflow-dock",
        className: "qf-dock",
        dataset: { minimized: uiState.minimized ? "true" : "false" }
      },
      pill,
      panel
    );

    document.body.appendChild(dock);
    dockEl = dock;
    panelEl = panel;
    pillEl = pill;
    return panel;
  }

  function syncSegElement(seg, mode) {
    if (!seg) return;
    seg.dataset.mode = mode;
    const btns = seg.querySelectorAll(".qf-seg-item");
    if (btns[0]) btns[0].classList.toggle("is-selected", mode === "sequential");
    if (btns[1]) btns[1].classList.toggle("is-selected", mode === "parallel");
  }

  function createModeSeg(extraClass = "") {
    return el(
      "div",
      {
        className: `qf-seg${extraClass ? ` ${extraClass}` : ""}`,
        dataset: { mode: settings.executionMode }
      },
      el("button", {
        type: "button",
        className: `qf-seg-item${settings.executionMode === "sequential" ? " is-selected" : ""}`,
        textContent: "Sequential",
        onclick: () => updateSettingsFromPage({ executionMode: "sequential" })
      }),
      el("button", {
        type: "button",
        className: `qf-seg-item${settings.executionMode === "parallel" ? " is-selected" : ""}`,
        textContent: "Parallel",
        onclick: () => updateSettingsFromPage({ executionMode: "parallel" })
      })
    );
  }

  function renderSettingsDrawer() {
    if (!panelEl) return;
    const drawer = panelEl.querySelector(".qf-settings-drawer");
    const inner = panelEl.querySelector(".qf-settings-inner");
    const settingsBtn = panelEl.querySelector(".qf-settings-btn");
    if (!drawer || !inner) return;

    drawer.classList.toggle("is-open", uiState.settingsOpen);
    if (settingsBtn) settingsBtn.classList.toggle("is-active", uiState.settingsOpen);

    const existing = inner.querySelector(".qf-settings-content");
    if (existing) {
      syncSegElement(existing.querySelector(".qf-seg"), settings.executionMode);
      const inputs = existing.querySelectorAll(".qf-switch-input");
      if (inputs[0]) inputs[0].checked = Boolean(settings.autoEnroll);
      if (inputs[1]) inputs[1].checked = Boolean(settings.keepAlive);
      if (inputs[2]) inputs[2].checked = Boolean(settings.notifications);
      return;
    }

    inner.replaceChildren(
      el(
        "div",
        { className: "qf-settings-content" },
        el(
          "div",
          { className: "qf-setting-row" },
          el(
            "div",
            { className: "qf-setting-copy" },
            el("span", { className: "qf-setting-label", textContent: "Execution Mode" }),
            el("span", { className: "qf-setting-sub", textContent: "One-by-one or concurrent" })
          ),
          createModeSeg()
        ),
        buildToggleRow(
          "Auto-Enroll",
          "Automatically accept new quests",
          settings.autoEnroll,
          (v) => updateSettingsFromPage({ autoEnroll: v })
        ),
        buildToggleRow(
          "Keep-Alive Audio",
          "Prevent tab throttling while AFK",
          settings.keepAlive,
          (v) => updateSettingsFromPage({ keepAlive: v })
        ),
        buildToggleRow(
          "Notifications",
          "Alert when a quest finishes",
          settings.notifications,
          (v) => updateSettingsFromPage({ notifications: v })
        )
      )
    );
  }

  function renderActionStripAndFilters() {
    if (!panelEl) return;
    const strip = panelEl.querySelector(".qf-action-strip");
    const filterTabs = panelEl.querySelector(".qf-filter-tabs");

    const all = Array.from(questMap.values());
    const unenrolledCount = all.filter((q) => q.status === "not_enrolled" && q.supported).length;

    if (strip) {
      let modePill = strip.querySelector(".qf-seg");
      let enrollBtn = strip.querySelector(".qf-enroll-btn");
      if (!modePill || !enrollBtn) {
        modePill = createModeSeg("qf-seg-compact");
        enrollBtn = el("button", {
          type: "button",
          className: "qf-btn qf-btn-subtle qf-enroll-btn",
          onclick: enrollAllQuests
        });
        strip.replaceChildren(modePill, el("div", { className: "qf-strip-btns" }, enrollBtn));
      }
      syncSegElement(modePill, settings.executionMode);
      enrollBtn.disabled = isEnrollingAll || unenrolledCount === 0;
      enrollBtn.textContent = isEnrollingAll
        ? "Enrolling..."
        : unenrolledCount > 0
          ? `Enroll All (${unenrolledCount})`
          : "All Enrolled";
    }

    if (filterTabs) {
      const counts = {
        all: all.length,
        active: all.filter((q) => ["active", "queued", "paused"].includes(q.status)).length,
        ready: all.filter((q) => q.status === "not_enrolled").length,
        claimable: all.filter((q) => q.status === "claimable").length,
        done: all.filter((q) => q.status === "completed").length
      };

      const defs = [
        ["all", "All"],
        ["active", "Active"],
        ["ready", "Available"],
        ["claimable", "Claimable"],
        ["done", "Done"]
      ];

      if (filterTabs.children.length !== defs.length) {
        filterTabs.replaceChildren(
          ...defs.map(([key, label]) =>
            el("button", {
              type: "button",
              className: "qf-chip",
              dataset: { filter: key },
              textContent: label,
              onclick: () => {
                uiState.filter = key;
                renderActionStripAndFilters();
                renderQuestList(true);
              }
            })
          )
        );
      }

      defs.forEach(([key, label], idx) => {
        const chip = filterTabs.children[idx];
        if (!chip) return;
        chip.classList.toggle("is-active", uiState.filter === key);
        const nextText = counts[key] > 0 ? `${label} ${counts[key]}` : label;
        if (chip.textContent !== nextText) chip.textContent = nextText;
      });
    }
  }

  function renderQuestList(forceRebuild = false) {
    if (!panelEl) return;
    const listEl = panelEl.querySelector(".qf-list");
    if (!listEl) return;

    const items = getFilteredQuests();
    const signature =
      `${uiState.filter}|${uiState.sort}|${uiState.search}|` +
      items.map((q) => `${q.id}:${q.status}:${q.error || ""}`).join(",");

    if (!forceRebuild && signature === lastListSignature && listEl.children.length > 0) {
      for (const q of items) patchEntryDom(q);
      return;
    }
    lastListSignature = signature;

    const prevScroll = listEl.scrollTop;
    if (!items.length) {
      listEl.replaceChildren(
        el("div", {
          className: "qf-empty",
          textContent: questMap.size === 0 ? "No active quests detected." : "No matching quests."
        })
      );
      return;
    }

    const nodes = items.map((q, idx) => {
      const pct =
        q.status === "completed" || q.status === "claimable"
          ? 100
          : q.secondsNeeded > 0
            ? Math.min(100, Math.round((q.secondsDone / q.secondsNeeded) * 100))
            : 0;
      const expiry = formatExpiry(q.expiresAt);
      const subParts = [q.rewardName, expiry].filter(Boolean).join(" · ");

      return el(
        "div",
        {
          className: `qf-item qf-status-${q.status}`,
          style: { "--qf-i": String(Math.min(idx, 8)) },
          dataset: { questId: q.id }
        },
        el(
          "div",
          { className: "qf-item-top" },
          el(
            "div",
            { className: "qf-item-titles" },
            el("span", { className: "qf-item-name", textContent: q.title, title: q.title }),
            el("span", { className: "qf-task-tag", textContent: q.taskLabel })
          ),
          el("div", { className: "qf-item-actions" }, buildQuestActionButton(q))
        ),
        el("div", { className: "qf-item-sub", textContent: subParts }),
        el(
          "div",
          { className: "qf-item-progress-row" },
          el("span", {
            className: "qf-item-detail",
            textContent: q.error || q.detail || "",
            title: q.error || q.detail || ""
          }),
          el("span", { className: "qf-item-pct", textContent: `${pct}%` })
        ),
        el(
          "div",
          { className: "qf-item-bar" },
          el("div", {
            className: "qf-item-bar-fill",
            style: { transform: `scaleX(${pct / 100})` }
          })
        )
      );
    });

    listEl.replaceChildren(...nodes);
    listEl.scrollTop = prevScroll;
  }

  function renderPanel(forceList = false) {
    if (!isOnQuestRoute()) {
      if (dockEl) dockEl.style.display = "none";
      return;
    }

    const panel = ensurePanel();
    if (!panel || !dockEl) return;
    dockEl.style.display = "block";
    dockEl.dataset.minimized = uiState.minimized ? "true" : "false";

    const refreshBtn = panel.querySelector(".qf-refresh-btn");
    if (refreshBtn) refreshBtn.classList.toggle("is-spinning", isScanning);

    const footerNote = panel.querySelector(".qf-footer-note");
    if (footerNote) {
      footerNote.textContent = isLeader
        ? "Local · Active tab"
        : "Synced from primary Discord tab";
    }

    updateHeaderMeta();
    if (!uiState.minimized) {
      const disclaimerBox = panel.querySelector(".qf-disclaimer");
      const toolbarEl = panel.querySelector(".qf-toolbar");
      const listEl = panel.querySelector(".qf-list");
      const drawerEl = panel.querySelector(".qf-settings-drawer");

      if (!disclaimerAccepted) {
        if (disclaimerBox) disclaimerBox.hidden = false;
        if (toolbarEl) toolbarEl.hidden = true;
        if (listEl) listEl.hidden = true;
        if (drawerEl) drawerEl.classList.remove("is-open");
      } else {
        if (disclaimerBox) disclaimerBox.hidden = true;
        if (toolbarEl) toolbarEl.hidden = false;
        if (listEl) listEl.hidden = false;
        renderSettingsDrawer();
        renderActionStripAndFilters();
        renderQuestList(forceList);
      }
    }
  }

  function decorateQuestCards() {
    if (!isOnQuestRoute()) return;
    for (const q of questMap.values()) {
      const tile =
        document.getElementById(`quest-tile-${q.id}`) ||
        document
          .querySelector(`a[href*="/quests/${CSS.escape(q.id)}"]`)
          ?.closest('article, [role="article"]');
      if (tile) {
        tile.dataset.qfStatus = q.status;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 11. Initialization & Event Listeners
  // ---------------------------------------------------------------------------
  function hookSpaNavigation() {
    let prevPath = location.pathname;
    const onNav = async () => {
      if (location.pathname === prevPath) return;
      prevPath = location.pathname;
      renderPanel();
      if (isOnQuestRoute()) {
        await refreshFromDiscord(true);
        syncQuestsFromStores();
        decorateQuestCards();
        scheduleExecution();
        renderPanel();
      }
    };

    const origPush = history.pushState;
    const origReplace = history.replaceState;
    history.pushState = function (...args) {
      const res = origPush.apply(this, args);
      window.dispatchEvent(new Event("qf:locationchange"));
      return res;
    };
    history.replaceState = function (...args) {
      const res = origReplace.apply(this, args);
      window.dispatchEvent(new Event("qf:locationchange"));
      return res;
    };

    window.addEventListener("popstate", onNav);
    window.addEventListener("hashchange", onNav);
    window.addEventListener("qf:locationchange", onNav);
  }

  async function initEngine() {
    if (window.__qfRunning) return;
    window.__qfRunning = true;

    const stored = await sendToExtension({ action: "qf_get_settings" });
    if (stored?.ok) {
      if (stored.settings) settings = { ...settings, ...stored.settings };
      disclaimerAccepted = Boolean(stored.disclaimerAccepted);
    }

    window.addEventListener("message", async (event) => {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.source !== "questflow-extension") return;

      if (data.type === "qf_settings_changed" && data.settings) {
        applySettingsChange(data.settings);
      } else if (data.type === "qf_disclaimer_accepted" && data.accepted) {
        disclaimerAccepted = true;
        renderPanel();
        await maybeAutoEnroll();
        scheduleExecution();
      } else if (data.type === "qf_command") {
        const cmd = data.command;
        const qid = data.questId;
        if (cmd === "refresh") {
          await refreshQuestsAndRender(true);
        } else if (cmd === "enroll_all") {
          await enrollAllQuests();
        } else if (cmd === "pause" && qid && questMap.has(qid)) {
          const q = questMap.get(qid);
          q._runToken = Math.random();
          removeFromQueue(qid);
          updateEntry(q, { status: "paused", detail: "Paused" });
        } else if ((cmd === "resume" || cmd === "retry") && qid && questMap.has(qid)) {
          const q = questMap.get(qid);
          updateEntry(q, { status: "queued", detail: "Queued", error: null });
          if (!runQueue.includes(q)) runQueue.push(q);
          scheduleExecution();
        } else if (cmd === "enroll_one" && qid && questMap.has(qid)) {
          await enrollQuest(questMap.get(qid));
        }
      }
    });

    const handleStoreUpdate = () => {
      syncQuestsFromStores();
      decorateQuestCards();
      scheduleSnapshotSync();
      maybeAutoEnroll().catch(() => {});
      scheduleExecution();
      renderPanel();
    };

    dispatcher.subscribe("QUESTS_ENROLL_SUCCESS", handleStoreUpdate);
    dispatcher.subscribe("QUESTS_CLAIM_REWARD_SUCCESS", handleStoreUpdate);
    dispatcher.subscribe("QUESTS_FETCH_CURRENT_QUESTS_SUCCESS", handleStoreUpdate);

    hookSpaNavigation();
    await refreshFromDiscord(true);
    syncQuestsFromStores();
    renderPanel();
    decorateQuestCards();
    scheduleSnapshotSync();
    await maybeAutoEnroll();
    scheduleExecution();

    setInterval(() => {
      if (document.hidden) return;
      syncQuestsFromStores();
      if (isOnQuestRoute()) {
        decorateQuestCards();
        renderPanel();
      }
    }, 4000);
  }

  discoverModules();
})();
