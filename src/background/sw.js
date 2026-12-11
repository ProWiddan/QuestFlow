/**
 * QuestFlow Background Service Worker
 * Manages persisted settings, synced quest snapshots, offscreen keep-alive,
 * desktop notifications, action badge state, and popup-to-tab command routing.
 */

const DEFAULT_SETTINGS = {
  executionMode: "sequential", // "sequential" | "parallel"
  autoEnroll: false,
  keepAlive: false,
  notifications: true
};

const DISCORD_URL_PATTERNS = [
  "https://discord.com/*",
  "https://canary.discord.com/*",
  "https://ptb.discord.com/*"
];

const OFFSCREEN_PATH = "src/offscreen/offscreen.html";

function isDiscordOrigin(url) {
  try {
    const parsed = new URL(url || "");
    return (
      parsed.protocol === "https:" &&
      ["discord.com", "canary.discord.com", "ptb.discord.com"].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

async function getSettings() {
  const stored = await chrome.storage.local.get({ qfSettings: DEFAULT_SETTINGS });
  const merged = { ...DEFAULT_SETTINGS, ...(stored.qfSettings || {}) };
  delete merged.autoClaim;
  return merged;
}

async function getDisclaimerAccepted() {
  const stored = await chrome.storage.local.get({ qfDisclaimerAccepted: false });
  return Boolean(stored.qfDisclaimerAccepted);
}

async function acceptDisclaimer() {
  await chrome.storage.local.set({ qfDisclaimerAccepted: true });
  await broadcastToDiscordTabs({ action: "qf_disclaimer_accepted", accepted: true });
  return true;
}

async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ qfSettings: next });
  await syncKeepAliveState(next);
  await broadcastToDiscordTabs({ action: "qf_settings_changed", settings: next });
  return next;
}

async function getSnapshot() {
  const stored = await chrome.storage.local.get({ qfSnapshot: null });
  return stored.qfSnapshot || null;
}

async function findDiscordTabs() {
  try {
    return await chrome.tabs.query({ url: DISCORD_URL_PATTERNS });
  } catch {
    return [];
  }
}

async function pickBestDiscordTab() {
  const tabs = await findDiscordTabs();
  if (!tabs.length) return null;
  const questTab = tabs.find(
    (t) => t.url && (t.url.includes("/quest-home") || t.url.includes("/quests/"))
  );
  if (questTab) return questTab;
  const activeTab = tabs.find((t) => t.active);
  return activeTab || tabs[0];
}

async function broadcastToDiscordTabs(payload) {
  const tabs = await findDiscordTabs();
  await Promise.allSettled(
    tabs.map((tab) => chrome.tabs.sendMessage(tab.id, payload).catch(() => {}))
  );
}

async function hasOffscreenDocument() {
  if (!chrome.runtime.getContexts) return false;
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
  });
  return contexts.length > 0;
}

async function ensureOffscreenDocument() {
  if (!chrome.offscreen?.createDocument) return false;
  if (await hasOffscreenDocument()) return true;
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["AUDIO_PLAYBACK"],
      justification: "Keep background Discord tabs active during quest automation."
    });
    return true;
  } catch (err) {
    const msg = String(err?.message || err).toLowerCase();
    return msg.includes("already") || msg.includes("single offscreen");
  }
}

async function closeOffscreenDocument() {
  if (!chrome.offscreen?.closeDocument) return;
  try {
    if (await hasOffscreenDocument()) {
      await chrome.offscreen.closeDocument();
    }
  } catch {
    // Ignore close errors
  }
}

async function syncKeepAliveState(settingsArg, metadata) {
  const settings = settingsArg || (await getSettings());
  const snapshot = await getSnapshot();
  const activeCount = snapshot?.summary?.active || 0;

  // Run offscreen audio if user enabled keepAlive AND either quests are active or keepAlive is forced on
  if (!settings.keepAlive) {
    await chrome.runtime
      .sendMessage({ target: "questflow-offscreen", type: "stop" })
      .catch(() => {});
    await closeOffscreenDocument();
    return { active: false };
  }

  const created = await ensureOffscreenDocument();
  if (!created) return { active: false };

  const meta = metadata || {
    title:
      activeCount > 0
        ? `QuestFlow · ${activeCount} running (${snapshot?.summary?.percentage ?? 0}%)`
        : "QuestFlow · Keep-Alive Active",
    artist: "QuestFlow",
    album: "Discord Quests"
  };

  const res = await chrome.runtime
    .sendMessage({
      target: "questflow-offscreen",
      type: "start",
      metadata: meta
    })
    .catch(() => null);

  return { active: !!res?.ok };
}

async function updateBadge(snapshot) {
  try {
    const summary = snapshot?.summary;
    if (!summary) {
      await chrome.action.setBadgeText({ text: "" });
      return;
    }
    if (summary.active > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: "#38A892" });
      await chrome.action.setBadgeText({ text: String(summary.active) });
      return;
    }
    if (summary.claimable > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: "#36A868" });
      await chrome.action.setBadgeText({ text: String(summary.claimable) });
      return;
    }
    await chrome.action.setBadgeText({ text: "" });
  } catch {
    // Ignore badge errors
  }
}

async function showNotification(title, message, questId) {
  const settings = await getSettings();
  if (!settings.notifications || !chrome.notifications?.create) return;
  const notifId = questId ? `qf-${questId}-${Date.now()}` : `qf-${Date.now()}`;
  chrome.notifications.create(notifId, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("assets/icons/icon128.png"),
    title: title || "QuestFlow",
    message: message || ""
  });
}

chrome.notifications?.onClicked?.addListener(async (notifId) => {
  chrome.notifications.clear(notifId).catch(() => {});
  const tab = await pickBestDiscordTab();
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId != null) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
  } else {
    await chrome.tabs.create({ url: "https://discord.com/quest-home", active: true });
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get("qfSettings");
  if (!current.qfSettings) {
    await chrome.storage.local.set({ qfSettings: DEFAULT_SETTINGS });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const action = message?.action;

  // Content script requests (must originate from Discord)
  if (
    action === "qf_get_settings" ||
    action === "qf_accept_disclaimer" ||
    action === "qf_sync_snapshot" ||
    action === "qf_notify" ||
    action === "qf_keepalive_metadata" ||
    action === "qf_update_settings_from_page"
  ) {
    if (!isDiscordOrigin(sender?.tab?.url)) {
      sendResponse({ ok: false, error: "Unauthorized origin" });
      return false;
    }
  }

  if (action === "qf_get_settings") {
    Promise.all([getSettings(), getDisclaimerAccepted()])
      .then(([settings, disclaimerAccepted]) =>
        sendResponse({ ok: true, settings, disclaimerAccepted })
      )
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (action === "qf_accept_disclaimer" || action === "qf_popup_accept_disclaimer") {
    acceptDisclaimer()
      .then((disclaimerAccepted) => sendResponse({ ok: true, disclaimerAccepted }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (action === "qf_update_settings_from_page") {
    saveSettings(message.patch || {})
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (action === "qf_sync_snapshot") {
    const snapshot = message.snapshot || null;
    chrome.storage.local
      .set({ qfSnapshot: snapshot })
      .then(async () => {
        await updateBadge(snapshot);
        const settings = await getSettings();
        if (settings.keepAlive && (await hasOffscreenDocument())) {
          const active = snapshot?.summary?.active || 0;
          const pct = snapshot?.summary?.percentage ?? 0;
          await chrome.runtime
            .sendMessage({
              target: "questflow-offscreen",
              type: "metadata",
              metadata: {
                title:
                  active > 0
                    ? `QuestFlow · ${active} running (${pct}%)`
                    : "QuestFlow · Keep-Alive Active",
                artist: "QuestFlow",
                album: "Discord Quests"
              }
            })
            .catch(() => {});
        }
        sendResponse({ ok: true });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (action === "qf_notify") {
    showNotification(message.title, message.message, message.questId)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  // Popup requests
  if (action === "qf_popup_state") {
    Promise.all([getSettings(), getSnapshot(), findDiscordTabs(), getDisclaimerAccepted()])
      .then(([settings, snapshot, tabs, disclaimerAccepted]) => {
        const questTab = tabs.find(
          (t) => t.url && (t.url.includes("/quest-home") || t.url.includes("/quests/"))
        );
        sendResponse({
          ok: true,
          settings,
          snapshot,
          disclaimerAccepted,
          hasDiscordTab: tabs.length > 0,
          hasQuestTab: !!questTab
        });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (action === "qf_popup_update_settings") {
    saveSettings(message.patch || {})
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (action === "qf_popup_command") {
    pickBestDiscordTab()
      .then(async (tab) => {
        if (!tab) {
          sendResponse({ ok: false, error: "No open Discord tab found" });
          return;
        }
        const res = await chrome.tabs
          .sendMessage(tab.id, {
            action: "qf_command",
            command: message.command,
            questId: message.questId || null
          })
          .catch(() => null);
        sendResponse(res || { ok: true });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (action === "qf_open_quests") {
    pickBestDiscordTab()
      .then(async (tab) => {
        if (tab) {
          await chrome.tabs.update(tab.id, {
            active: true,
            url: tab.url?.includes("/quest-home") ? undefined : "https://discord.com/quest-home"
          });
          if (tab.windowId != null) {
            await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
          }
        } else {
          await chrome.tabs.create({ url: "https://discord.com/quest-home", active: true });
        }
        sendResponse({ ok: true });
      })
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});
