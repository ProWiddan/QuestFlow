# QuestFlow

Open-source, privacy-first Chrome extension (Manifest V3) for tracking and automating Discord Quests locally inside your browser.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Manifest: V3](https://img.shields.io/badge/Manifest-V3-38A892.svg)](#)
[![Browser: Chromium](https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge%20%7C%20Brave-555555.svg)](#)

---

## Features

- **100% local execution** — runs entirely inside your browser on `discord.com`, `canary.discord.com`, and `ptb.discord.com` with zero external servers, telemetry, or token sharing
- **First-launch risk gate** — blocks all automation and enrollment until the user explicitly acknowledges the Discord account ban risk
- **Video quests** — progresses `WATCH_VIDEO` and `WATCH_VIDEO_ON_MOBILE` via `/quests/{id}/video-progress` while respecting enrollment timing
- **Desktop play quests** — sends `/quests/{id}/heartbeat` ticks using a static `declarativeNetRequest` Discord Desktop `User-Agent` rule
- **Stream quests** — spoofs `getStreamerActiveStreamMetadata` for `STREAM_ON_DESKTOP` while you stream in a voice channel
- **Activity quests** — sends `PLAY_ACTIVITY` heartbeats over an available private or guild voice channel
- **Sequential & Parallel modes** — run one quest at a time or all enrolled supported quests concurrently, with automatic Discord refresh on mode switch
- **Multi-tab leader election** — uses `BroadcastChannel` so only one open Discord tab executes heartbeats while syncing live state to other tabs
- **Auto-Enroll & Enroll All** — enrolls supported quests with built-in `429` rate-limit cooldown handling
- **Manual CAPTCHA claim flow** — no broken auto-claim; completed quests highlight as `Claimable` with a direct link into Discord to pass CAPTCHA verification
- **In-page dock & toolbar popup** — translucent obsidian UI on `/quest-home` and `/quests/*`, minimizable to a corner pill, synced with the browser toolbar popup
- **Search, filter & sort** — filter by status (`All`, `Active`, `Available`, `Claimable`, `Done`) and sort by default, expiry, duration, or progress
- **Offscreen keep-alive** — optional locally generated silent WAV loop via `chrome.offscreen` to prevent background tab throttling while AFK
- **Desktop notifications & badge** — optional browser notifications on quest completion and live toolbar badge counts

---

## How it works

| Quest task type | Automation method | Notes |
|---|---|---|
| `WATCH_VIDEO` | `POST /quests/{id}/video-progress` | Advances within `enrolledAt` elapsed window |
| `WATCH_VIDEO_ON_MOBILE` | `POST /quests/{id}/video-progress` | Same progress endpoint as desktop video |
| `PLAY_ON_DESKTOP` | `POST /quests/{id}/heartbeat` (`60 s`) | Uses `rules.json` desktop `User-Agent` header |
| `STREAM_ON_DESKTOP` | `StreamerStore` metadata override | Requires active voice channel screen share |
| `PLAY_ACTIVITY` | `POST /quests/{id}/heartbeat` (`20 s`) | Uses an available DM or guild voice channel |
| `ACHIEVEMENT_IN_ACTIVITY` | Manual / unsupported | Marked as unsupported in 100% local mode |

```text
MAIN WORLD (main.js)                  ISOLATED BRIDGE (bridge.js)          SERVICE WORKER (sw.js)
  discover webpack modules              relay postMessage <-> runtime        persist settings & snapshot
  run quest loops / UI dock    <---->   forward popup commands       <---->  update badge & notifications
  BroadcastChannel leader sync          inject extension metadata            manage offscreen keep-alive
```

---

## Installation

### Requirements

- Any Chromium-based desktop browser (Google Chrome, Microsoft Edge, Brave, Arc)
- Developer Mode enabled in `chrome://extensions`

### Load unpacked

1. Clone this repository or download the ZIP:

```bash
git clone https://github.com/ProWiddan/QuestFlow.git
```

2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the `QuestFlow` folder.
5. Open [Discord Quests](https://discord.com/quest-home) and review the first-launch warning before continuing.

---

## Controls & settings

| Setting / Control | Default | Behavior |
|---|---|---|
| **Execution Mode** | `Sequential` | `Sequential` runs one quest at a time; `Parallel` runs all queued quests concurrently and auto-refreshes on switch |
| **Auto-Enroll** | `Off` | Automatically enrolls newly discovered supported quests (paced with `429` backoff) |
| **Keep-Alive Audio** | `Off` | Loops a silent in-memory WAV via `chrome.offscreen` (`AUDIO_PLAYBACK`) to prevent tab throttling |
| **Desktop Notifications** | `On` | Fires a `chrome.notifications` alert when a quest finishes and is ready to claim |
| **Minimize (`—`)** | Expanded | Collapses the panel into a compact bottom-right launcher pill (`localStorage`) |

---

## Project structure

```text
QuestFlow/
├── manifest.json                 # MV3 manifest (permissions scoped to *.discord.com)
├── rules.json                    # declarativeNetRequest desktop User-Agent rule
├── LICENSE                       # MIT License
├── PRIVACY.md                    # Privacy policy (zero data collection)
├── README.md                     # Documentation
├── .gitignore
├── assets/
│   └── icons/                    # Extension icons (SVG + 16/32/48/128 PNG)
└── src/
    ├── background/
    │   └── sw.js                 # Service worker: storage, badge, notifications, offscreen
    ├── offscreen/
    │   ├── offscreen.html        # Offscreen audio host
    │   └── offscreen.js          # Local silent 8kHz PCM WAV loop
    ├── content/
    │   ├── bridge.js             # Isolated-world postMessage <-> runtime bridge
    │   ├── main.js               # Main-world Discord integration, quest runner, dock UI
    │   └── panel.css             # Translucent obsidian dock & tile styles
    └── popup/
        ├── popup.html            # Toolbar popup markup
        ├── popup.css             # Toolbar popup styles
        └── popup.js              # Live-synced popup controller
```

---

## Safety & disclaimer

- **Use at your own risk.** Discord strictly prohibits automated quest progression and actively suspends or bans accounts detected using auto-questers.
- QuestFlow enforces a first-launch acknowledgment prompt before any quest loop or enrollment can run.
- Reward claiming is intentionally **manual** — clicking **Claim** opens the quest directly in Discord so you can complete CAPTCHA verification yourself.
- No Discord tokens, cookies, or account credentials are ever read or transmitted outside `discord.com`. See [PRIVACY.md](PRIVACY.md).

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Panel does not appear | Not on a Quest route | Navigate to `/quest-home` or `/quests/...` and reload once after installing |
| Automation does not start | First-launch warning not accepted | Click **I Understand, Continue** in the panel or toolbar popup |
| `PLAY_ON_DESKTOP` quests missing | Browser cached mobile/web flags | Reload the Discord tab after enabling the extension so `rules.json` applies |
| `STREAM_ON_DESKTOP` times out | No active voice stream | Join a voice channel and start streaming any window/screen within 90 s |
| `PLAY_ACTIVITY` fails | No voice channel found | Ensure you have access to at least one DM call or server voice channel |
| `Enroll All` pauses | Discord `429` enrollment rate limit | Wait for the cooldown returned by Discord and retry |

---

## License

MIT License. See [LICENSE](LICENSE).

---

## Contributing

Issues and pull requests are welcome. Please:

1. Test changes unpacked in Chrome/Edge on `discord.com/quest-home`.
2. Verify all scripts pass `node --check` without syntax errors.
3. Keep the extension 100% local (no external APIs, analytics, or token extraction).

---

## Contact

- **Developer:** Sujayram Prasad ([ProWiddan](https://github.com/ProWiddan))
- **Website:** [prowiddan.me](https://prowiddan.me)
- **Email:** sujayramprasad@gmail.com
