/**
 * QuestFlow Content Script Bridge (ISOLATED world)
 * Relays messages between the MAIN-world quest engine and the extension service worker.
 */
(function () {
  "use strict";

  if (window.__qfBridgeInjected) return;
  window.__qfBridgeInjected = true;

  try {
    if (chrome?.runtime?.getURL) {
      document.documentElement.dataset.qfExtensionUrl = chrome.runtime.getURL("");
      const version = chrome.runtime.getManifest()?.version;
      if (version) document.documentElement.dataset.qfVersion = version;
    }
  } catch {
    // Ignore dataset errors
  }

  const ALLOWED_ACTIONS = new Set([
    "qf_get_settings",
    "qf_accept_disclaimer",
    "qf_update_settings_from_page",
    "qf_sync_snapshot",
    "qf_notify"
  ]);

  function sendWithRetry(message, callback, attempt = 0) {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        const err = chrome.runtime.lastError;
        if (err && attempt < 3) {
          setTimeout(() => sendWithRetry(message, callback, attempt + 1), 150 + attempt * 150);
          return;
        }
        callback(err ? { ok: false, error: err.message || String(err) } : response || { ok: false });
      });
    } catch (err) {
      if (attempt < 3) {
        setTimeout(() => sendWithRetry(message, callback, attempt + 1), 150 + attempt * 150);
        return;
      }
      callback({ ok: false, error: err?.message || String(err) });
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (
      !data ||
      data.source !== "questflow-main" ||
      data.type !== "qf_runtime_request" ||
      typeof data.requestId !== "string" ||
      !ALLOWED_ACTIONS.has(data.message?.action)
    ) {
      return;
    }

    sendWithRetry(data.message, (response) => {
      window.postMessage(
        {
          source: "questflow-extension",
          type: "qf_runtime_response",
          requestId: data.requestId,
          response
        },
        "*"
      );
    });
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.action === "qf_settings_changed") {
      window.postMessage(
        {
          source: "questflow-extension",
          type: "qf_settings_changed",
          settings: message.settings
        },
        "*"
      );
      sendResponse({ ok: true });
      return false;
    }

    if (message?.action === "qf_disclaimer_accepted") {
      window.postMessage(
        {
          source: "questflow-extension",
          type: "qf_disclaimer_accepted",
          accepted: Boolean(message.accepted)
        },
        "*"
      );
      sendResponse({ ok: true });
      return false;
    }

    if (message?.action === "qf_command") {
      window.postMessage(
        {
          source: "questflow-extension",
          type: "qf_command",
          command: message.command,
          questId: message.questId || null
        },
        "*"
      );
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
