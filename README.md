<div align="center">

# QuestFlow — Discord Quest Extension

**A clean, lightweight Chrome extension for tracking and automating Discord Quests directly in your browser.**

[![GitHub stars](https://img.shields.io/github/stars/ProWiddan/QuestFlow?style=flat&color=38A892)](https://github.com/ProWiddan/QuestFlow/stargazers)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Manifest: V3](https://img.shields.io/badge/Manifest-V3-38A892.svg)](#)
[![Browser: Chromium](https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge%20%7C%20Brave-555555.svg)](#)

[Installation](#installation) · [Features](#features) · [FAQ](#faq) · [Privacy Policy](PRIVACY.md)

</div>

---

## Preview

<div align="center">
  <img src="docs/assets/toolbar-popup.png" alt="QuestFlow Discord Quest Chrome Extension Toolbar Popup" width="380" />
  <br />
  <sub><em>Browser toolbar popup synced live with Discord Quests</em></sub>
</div>

---

## Features

- **Core Quest Support** — Automates **Video**, **Mobile Video**, **Desktop Play**, **Stream**, and **Activity** quests (including Discord Orbs and in-game rewards).
- **Sequential & Parallel Modes** — Complete quests one at a time or run all queued quests together, with automatic refresh when switching modes.
- **Auto-Enroll & Queue Controls** — Accept available quests in one click or automatically, and pause, resume, or retry anytime.
- **Manual Reward Claiming** — Highlights finished quests as claimable and opens Discord directly so you can pass CAPTCHA verification yourself.
- **Minimizable Translucent Dock & Popup** — Unobtrusive dark panel on Discord Quest pages that minimizes to a corner pill, synced with the toolbar popup.
- **Search, Filter & Sort** — Quickly filter by status (`All`, `Active`, `Available`, `Claimable`, `Done`) and sort by expiry, duration, or progress.
- **Keep-Alive & Notifications** — Optional silent background keep-alive for AFK sessions and desktop alerts when a quest finishes.
- **Private by Design** — Runs completely inside your browser on `discord.com` with no external services.
- **First-Launch Safety Prompt** — Requires acknowledging the "Use at Your Own Risk" warning before any automation starts.

---

## Installation

### Requirements

- Any Chromium-based desktop browser (Google Chrome, Microsoft Edge, Brave, or Arc)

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

## FAQ

**Is QuestFlow safe to inspect and use?**  
All source code is available in this repository under the MIT License and runs locally in your browser. See [PRIVACY.md](PRIVACY.md) for details.

**Can Discord ban accounts for quest automation?**  
Yes. Discord prohibits automated quest progression and may suspend or ban accounts detected using auto-questers. QuestFlow displays a "Use at Your Own Risk" notice on first launch before running anything.

**Why doesn't QuestFlow auto-claim rewards?**  
Discord requires CAPTCHA verification to claim rewards. When a quest completes, QuestFlow notifies you and provides a **Claim** button that opens the quest in Discord.

**Which browsers are supported?**  
Google Chrome, Microsoft Edge, Brave, Arc, and other Chromium-based desktop browsers supporting Manifest V3.

---

## Project structure

```text
QuestFlow/
├── manifest.json                 # Extension configuration (Manifest V3)
├── rules.json                    # Browser request rules
├── LICENSE                       # MIT License
├── PRIVACY.md                    # Privacy policy
├── README.md                     # Documentation
├── assets/icons/                 # Extension icons
├── docs/                         # GitHub Pages site & preview assets
└── src/
    ├── background/               # Background worker & notifications
    ├── offscreen/                # Keep-alive helper
    ├── content/                  # Discord page integration & panel UI
    └── popup/                    # Browser toolbar popup
```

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

## Support

If QuestFlow helped you out, feel free to leave a **Star** on the repository.

---

## License

MIT License. See [LICENSE](LICENSE).

---

## Contributing

Issues and pull requests are welcome. Please test changes in Chrome or Edge on `discord.com/quest-home`.

---

## Contact

- **Developer:** Sujayram Prasad ([ProWiddan](https://github.com/ProWiddan))
- **Website:** [prowiddan.me](https://prowiddan.me)
- **Email:** sujayramprasad@gmail.com
