/**
 * QuestFlow Toolbar Popup Controller
 * Displays live synced quest state and dispatches settings/actions via sw.js.
 */
(function () {
  "use strict";

  const state = {
    settings: {
      executionMode: "sequential",
      autoEnroll: false,
      keepAlive: false,
      notifications: true
    },
    disclaimerAccepted: false,
    snapshot: null,
    hasDiscordTab: false,
    hasQuestTab: false,
    filter: "all",
    search: ""
  };

  const disclaimerView = document.getElementById("disclaimer-view");
  const mainView = document.getElementById("main-view");
  const acceptDisclaimerBtn = document.getElementById("accept-disclaimer");
  const connBadge = document.getElementById("conn-badge");
  const statSummary = document.getElementById("stat-summary");
  const summaryActions = document.getElementById("summary-actions");
  const modeSeg = document.getElementById("mode-seg");
  const modeSeqBtn = document.getElementById("mode-seq");
  const modeParBtn = document.getElementById("mode-par");
  const optAutoEnroll = document.getElementById("opt-auto-enroll");
  const optKeepAlive = document.getElementById("opt-keep-alive");
  const optNotifications = document.getElementById("opt-notifications");
  const searchInput = document.getElementById("search-input");
  const filterRow = document.getElementById("filter-row");
  const questList = document.getElementById("quest-list");

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined) continue;
      if (k === "className") node.className = v;
      else if (k === "textContent") node.textContent = String(v);
      else if (k === "style" && typeof v === "object") {
        for (const [sk, sv] of Object.entries(v)) {
          if (sk.startsWith("--")) node.style.setProperty(sk, String(sv));
          else node.style[sk] = sv;
        }
      } else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(v)) {
          node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (typeof v === "boolean") {
        if (v) node.setAttribute(k, "");
      } else {
        node.setAttribute(k, String(v));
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

  function sendRuntime(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (res) => resolve(res || null));
    });
  }

  async function updateSettings(patch) {
    state.settings = { ...state.settings, ...patch };
    renderControls();
    await sendRuntime({ action: "qf_popup_update_settings", patch });
  }

  async function sendCommand(command, questId = null) {
    await sendRuntime({ action: "qf_popup_command", command, questId });
    setTimeout(loadState, 300);
  }

  function renderControls() {
    if (modeSeg) modeSeg.dataset.mode = state.settings.executionMode;
    modeSeqBtn.classList.toggle("is-selected", state.settings.executionMode === "sequential");
    modeParBtn.classList.toggle("is-selected", state.settings.executionMode === "parallel");
    optAutoEnroll.checked = Boolean(state.settings.autoEnroll);
    optKeepAlive.checked = Boolean(state.settings.keepAlive);
    optNotifications.checked = Boolean(state.settings.notifications);
  }

  function renderSummary() {
    if (state.hasQuestTab) {
      connBadge.textContent = "Active";
      connBadge.classList.add("is-connected");
    } else if (state.hasDiscordTab) {
      connBadge.textContent = "Discord Open";
      connBadge.classList.add("is-connected");
    } else {
      connBadge.textContent = "Offline";
      connBadge.classList.remove("is-connected");
    }

    const summary = state.snapshot?.summary;
    if (!state.hasDiscordTab) {
      statSummary.textContent = "Open Discord Quests to start";
      summaryActions.replaceChildren(
        el("button", {
          type: "button",
          className: "btn btn-primary",
          textContent: "Open Quests",
          onclick: () => sendRuntime({ action: "qf_open_quests" })
        })
      );
      return;
    }

    if (!summary) {
      statSummary.textContent = "Waiting for quest sync...";
    } else {
      const parts = [`${summary.total} quests`];
      if (summary.active > 0) parts.push(`${summary.active} running`);
      if (summary.claimable > 0) parts.push(`${summary.claimable} claimable`);
      statSummary.textContent = parts.join(" · ");
    }

    const quests = state.snapshot?.quests || [];
    const hasUnenrolled = quests.some((q) => q.status === "not_enrolled");

    const btns = [
      el("button", {
        type: "button",
        className: "btn",
        textContent: "Refresh",
        onclick: () => sendCommand("refresh")
      })
    ];

    if (hasUnenrolled) {
      btns.push(
        el("button", {
          type: "button",
          className: "btn",
          textContent: "Enroll All",
          onclick: () => sendCommand("enroll_all")
        })
      );
    }

    if (!state.hasQuestTab) {
      btns.push(
        el("button", {
          type: "button",
          className: "btn btn-primary",
          textContent: "Quests Tab",
          onclick: () => sendRuntime({ action: "qf_open_quests" })
        })
      );
    }

    summaryActions.replaceChildren(...btns);
  }

  function renderFilters() {
    const defs = [
      ["all", "All"],
      ["active", "Active"],
      ["ready", "Available"],
      ["claimable", "Claimable"],
      ["done", "Done"]
    ];
    if (filterRow.children.length !== defs.length) {
      filterRow.replaceChildren(
        ...defs.map(([key, label]) =>
          el("button", {
            type: "button",
            className: "chip",
            textContent: label,
            onclick: () => {
              state.filter = key;
              renderFilters();
              renderQuestList(true);
            }
          })
        )
      );
    }
    defs.forEach(([key], idx) => {
      const btn = filterRow.children[idx];
      if (btn) btn.classList.toggle("is-active", state.filter === key);
    });
  }

  let lastPopupSignature = "";

  function renderQuestList(forceRebuild = false) {
    const prevScroll = questList.scrollTop;
    let items = state.snapshot?.quests ? [...state.snapshot.quests] : [];
    const query = state.search.trim().toLowerCase();

    if (state.filter === "active") {
      items = items.filter((q) => ["active", "queued", "paused"].includes(q.status));
    } else if (state.filter === "ready") {
      items = items.filter((q) => q.status === "not_enrolled");
    } else if (state.filter === "claimable") {
      items = items.filter((q) => q.status === "claimable");
    } else if (state.filter === "done") {
      items = items.filter((q) => q.status === "completed");
    }

    if (query) {
      items = items.filter(
        (q) =>
          (q.title || "").toLowerCase().includes(query) ||
          (q.rewardName || "").toLowerCase().includes(query) ||
          (q.taskLabel || "").toLowerCase().includes(query)
      );
    }

    const sig =
      `${state.filter}|${state.search}|${state.hasDiscordTab}|` +
      items.map((q) => `${q.id}:${q.status}:${q.error || ""}`).join(",");

    if (!forceRebuild && sig === lastPopupSignature && questList.children.length > 0) {
      items.forEach((q) => {
        const row = questList.querySelector(`.quest-row[data-quest-id="${CSS.escape(q.id)}"]`);
        if (!row) return;
        const pct =
          q.status === "completed" || q.status === "claimable"
            ? 100
            : q.secondsNeeded > 0
              ? Math.min(100, Math.round((q.secondsDone / q.secondsNeeded) * 100))
              : 0;
        const detail = row.querySelector(".quest-detail");
        if (detail) detail.textContent = q.error || q.detail || q.rewardName;
        const pctEl = row.querySelector(".quest-pct");
        if (pctEl) pctEl.textContent = `${pct}%`;
        const fill = row.querySelector(".bar-fill");
        if (fill) fill.style.transform = `scaleX(${pct / 100})`;
      });
      return;
    }
    lastPopupSignature = sig;

    if (!items.length) {
      questList.replaceChildren(
        el("div", {
          className: "empty",
          textContent: state.snapshot
            ? "No matching quests."
            : "Open Discord Quests to sync quest progress."
        })
      );
      return;
    }

    const rows = items.map((q, idx) => {
      const pct =
        q.status === "completed" || q.status === "claimable"
          ? 100
          : q.secondsNeeded > 0
            ? Math.min(100, Math.round((q.secondsDone / q.secondsNeeded) * 100))
            : 0;

      let actionBtn = null;
      if (state.hasDiscordTab) {
        if (q.status === "not_enrolled") {
          actionBtn = el("button", {
            type: "button",
            className: "btn",
            textContent: "Enroll",
            onclick: () => sendCommand("enroll_one", q.id)
          });
        } else if (q.status === "active" || q.status === "queued") {
          actionBtn = el("button", {
            type: "button",
            className: "btn",
            textContent: "Pause",
            onclick: () => sendCommand("pause", q.id)
          });
        } else if (q.status === "paused" || q.status === "failed") {
          actionBtn = el("button", {
            type: "button",
            className: "btn",
            textContent: q.status === "failed" ? "Retry" : "Resume",
            onclick: () => sendCommand(q.status === "failed" ? "retry" : "resume", q.id)
          });
        } else if (q.status === "claimable") {
          actionBtn = el("button", {
            type: "button",
            className: "btn btn-primary",
            textContent: "Claim",
            title: "Open Discord Quests to complete CAPTCHA and claim",
            onclick: () => sendRuntime({ action: "qf_open_quests" })
          });
        }
      }

      return el(
        "div",
        {
          className: `quest-row status-${q.status}`,
          style: { "--qf-i": String(Math.min(idx, 8)) },
          dataset: { questId: q.id }
        },
        el(
          "div",
          { className: "quest-top" },
          el(
            "div",
            { className: "quest-title-wrap" },
            el("span", { className: "quest-title", textContent: q.title, title: q.title }),
            el("span", { className: "quest-tag", textContent: q.taskLabel })
          ),
          actionBtn
        ),
        el(
          "div",
          { className: "quest-meta" },
          el("span", { className: "quest-detail", textContent: q.error || q.detail || q.rewardName }),
          el("span", { className: "quest-pct", textContent: `${pct}%` })
        ),
        el("div", { className: "bar" }, el("div", { className: "bar-fill", style: { transform: `scaleX(${pct / 100})` } }))
      );
    });

    questList.replaceChildren(...rows);
    questList.scrollTop = prevScroll;
  }

  function renderGate() {
    disclaimerView.hidden = state.disclaimerAccepted;
    mainView.hidden = !state.disclaimerAccepted;
  }

  async function loadState() {
    const res = await sendRuntime({ action: "qf_popup_state" });
    if (!res?.ok) return;
    state.settings = { ...state.settings, ...(res.settings || {}) };
    state.disclaimerAccepted = Boolean(res.disclaimerAccepted);
    state.snapshot = res.snapshot || null;
    state.hasDiscordTab = Boolean(res.hasDiscordTab);
    state.hasQuestTab = Boolean(res.hasQuestTab);
    renderGate();
    renderControls();
    renderSummary();
    renderFilters();
    renderQuestList();
  }

  acceptDisclaimerBtn.addEventListener("click", async () => {
    const res = await sendRuntime({ action: "qf_popup_accept_disclaimer" });
    if (res?.ok) {
      state.disclaimerAccepted = true;
      renderGate();
      loadState();
    }
  });

  modeSeqBtn.addEventListener("click", () => updateSettings({ executionMode: "sequential" }));
  modeParBtn.addEventListener("click", () => updateSettings({ executionMode: "parallel" }));
  optAutoEnroll.addEventListener("change", () =>
    updateSettings({ autoEnroll: optAutoEnroll.checked })
  );
  optKeepAlive.addEventListener("change", () =>
    updateSettings({ keepAlive: optKeepAlive.checked })
  );
  optNotifications.addEventListener("change", () =>
    updateSettings({ notifications: optNotifications.checked })
  );
  searchInput.addEventListener("input", () => {
    state.search = searchInput.value;
    renderQuestList();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.qfDisclaimerAccepted) {
      state.disclaimerAccepted = Boolean(changes.qfDisclaimerAccepted.newValue);
      renderGate();
    }
    if (changes.qfSnapshot) {
      state.snapshot = changes.qfSnapshot.newValue || null;
      renderSummary();
      renderQuestList();
    }
    if (changes.qfSettings) {
      state.settings = { ...state.settings, ...(changes.qfSettings.newValue || {}) };
      renderControls();
    }
  });

  loadState();
})();
