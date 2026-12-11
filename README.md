# QuestFlow

Open-source, privacy-first Chrome extension for tracking and automating Discord Quests directly inside your browser.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Manifest: V3](https://img.shields.io/badge/Manifest-V3-38A892.svg)](#)
[![Browser: Chromium](https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge%20%7C%20Brave-555555.svg)](#)

---

## Preview

<div align="center">
  <img src="docs/assets/toolbar-popup.png" alt="QuestFlow Toolbar Popup" width="380" />
  <br />
  <sub><em>Live-synced browser toolbar popup</em></sub>
</div>

---

## Features

- **100% Local & Private** — Runs completely inside your browser with no external servers, tracking, or account data sharing.
- **Supports Core Quest Types** — Automates Video, Mobile Video, Desktop Play, Stream, and Activity quests.
- **Sequential & Parallel Modes** — Complete quests one by one or all at once, with automatic refresh when switching modes.
- **Auto-Enroll & Queue Controls** — Accept available quests in one click or automatically, and pause, resume, or retry anytime.
- **Manual Reward Claiming** — Highlights finished quests as claimable and opens Discord directly so you can complete CAPTCHA verification yourself.
- **Clean Interface & Toolbar Popup** — Translucent dark panel on Discord Quest pages that minimizes into a corner pill, synced with the browser toolbar popup.
- **Search, Filter & Sort** — Filter quests by status (`All`, `Active`, `Available`, `Claimable`, `Done`) and sort by expiry, duration, or progress.
- **Keep-Alive & Notifications** — Optional background keep-alive for AFK sessions and desktop alerts when a quest finishes.
- **First-Launch Safety Prompt** — Displays a clear "Use at Your Own Risk" notice before any automation runs.

---

## Installation

### Requirements

- Any Chromium-based browser (Google Chrome, Microsoft Edge, Brave, Arc)

### Steps

1. Clone the repository (unzipping is not required):

```bash
git clone https://github.com/ProWiddan/QuestFlow.git
```

2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Turn on **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the `QuestFlow` folder.
5. Visit [Discord Quests](https://discord.com/quest-home) and review the first-launch notice to begin.

---

## Controls & settings

| Setting / Control | Default | Description |
|---|---|---|
| **Execution Mode** | `Sequential` | Run quests one at a time (`Sequential`) or all together (`Parallel`) |
| **Auto-Enroll** | `Off` | Automatically accepts new supported quests |
| **Keep-Alive Audio** | `Off` | Keeps background tabs active while you are away |
| **Desktop Notifications** | `On` | Sends a notification when a quest is ready to claim |
| **Minimize (`—`)** | Expanded | Collapses the panel into a compact bottom-right pill |

---

## Project structure

```text
QuestFlow/
├── manifest.json                 # Extension configuration
├── rules.json                    # Browser request rules
├── LICENSE                       # MIT License
├── PRIVACY.md                    # Privacy policy
├── README.md                     # Documentation
├── assets/icons/                 # Extension icons
├── docs/assets/                  # README screenshots
└── src/
    ├── background/               # Background worker & notifications
    ├── offscreen/                # Keep-alive helper
    ├── content/                  # Discord page integration & panel UI
    └── popup/                    # Browser toolbar popup
```

---

## Safety & disclaimer

- **Use at your own risk.** Discord prohibits automated quest completion and may suspend or ban accounts detected using auto-questers.
- QuestFlow requires you to acknowledge this risk on first launch before any automation runs.
- Reward claiming is **manual** — clicking **Claim** opens the quest in Discord so you can complete the CAPTCHA yourself.
- Your Discord credentials and cookies never leave your browser. See [PRIVACY.md](PRIVACY.md).

---

## Troubleshooting

| Issue | Likely cause | Fix |
|---|---|---|
| Panel doesn't show up | Not on the Quests page | Go to `discord.com/quest-home` and refresh the tab once |
| Automation won't start | Risk notice not accepted | Click **I Understand, Continue** in the panel or popup |
| Desktop Play quests missing | Cached browser state | Reload Discord after enabling the extension |
| Stream quest times out | No active stream | Join a voice channel and start streaming within 90 seconds |
| Enroll All pauses | Discord rate limit | Wait for the cooldown timer and try again |

---

## License

MIT License. See [LICENSE](LICENSE).

---

## Contributing

Issues and pull requests are welcome. Please test changes in Chrome/Edge on `discord.com/quest-home` and keep the extension 100% local with no external APIs or data collection.

---

## Contact

- **Developer:** Sujayram Prasad ([ProWiddan](https://github.com/ProWiddan))
- **Website:** [prowiddan.me](https://prowiddan.me)
- **Email:** sujayramprasad@gmail.com
