# Privacy Policy for QuestFlow

**Last updated:** December 11, 2026

QuestFlow is an open-source Chrome extension developed by Sujayram Prasad ([ProWiddan](https://github.com/ProWiddan)). It is designed to operate 100% locally inside your browser.

## Data Collection

**QuestFlow does not collect, store, transmit, or sell any personal data, Discord tokens, cookies, messages, or analytics.**

- There are **no** external backend servers, telemetry endpoints, crash reporters, or third-party tracking scripts.
- All communication happens strictly between your browser tab and Discord (`discord.com`, `canary.discord.com`, `ptb.discord.com`).

## Local Browser Storage

QuestFlow uses `chrome.storage.local` (and `localStorage` on Discord for UI panel minimization state) solely to remember:

- User preferences (`executionMode`, `autoEnroll`, `keepAlive`, `notifications`)
- First-launch risk-notice acknowledgment (`qfDisclaimerAccepted`)
- A local snapshot of active Discord Quest progress so the toolbar popup stays in sync with your open Discord tab

This data never leaves your device and is removed if you uninstall the extension or clear browser extension data.

## Permissions Explained

- **`storage`**: Persists your local settings, acknowledgment state, and quest progress snapshot.
- **`offscreen`**: Plays a locally generated silent WAV audio loop in memory when you enable *Keep-Alive Audio* to prevent background tab throttling.
- **`notifications`**: Displays optional desktop notifications when a quest finishes.
- **`declarativeNetRequestWithHostAccess` & Discord host permissions (`https://discord.com/*`, `https://canary.discord.com/*`, `https://ptb.discord.com/*`)**: Applies the desktop `User-Agent` header rule on Discord requests and renders the QuestFlow UI on Discord Quest pages.

## Contact

For questions or privacy inquiries, open an issue on [GitHub](https://github.com/ProWiddan/QuestFlow) or email `sujayramprasad@gmail.com`.
