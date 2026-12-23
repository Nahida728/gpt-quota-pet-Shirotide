# GPT-Shirotide / GPT-白汐

[简体中文](README.md) · [Download 2.2.1 stable](https://github.com/Nahida728/gpt-quota-pet-Shirotide/releases/tag/v2.2.1)

**GPT-Shirotide** is a Windows x64 Electron workspace and white-dragon desktop companion for Codex quotas, tasks, token usage and API-equivalent costs.

**2.2.1 stable** improves pagination and spacing in model price tables. Cache write durations appear in the column headings, and the window stays the same height across pages.

### Running app screenshots

Captured from the Windows x64 2.0.0-rc.2 build.

![GPT-Shirotide workspace](docs/screenshots/workspace-en.png)

<p align="center"><img src="docs/screenshots/pet.png" width="280" alt="Desktop pet with five-hour and weekly quotas"></p>

### Features

| Area | What it provides |
| --- | --- |
| Overview | Five-hour and weekly quotas, task queue, trends, task history and weekly depletion warnings |
| Usage and cost | Account totals, provider records, model sources, day/week/month charts and vendor pricing |
| Task center | Compact multi-column cards, running/pending filters, sorting, goals, subagents and centered detail dialogs |
| Quotas and resets | Recovery times, credits, permanent grant/consumption history, announcements, calendars and subscription details |
| Client updates | Codex version history, pending updates and Shirotide downloads |
| Settings | Pet, audio, pinning, tray behavior, custom backgrounds, glass appearance, sources, diagnostics and app updates |

The sidebar shows the signed-in Codex email and profile picture. Notifications cover rising reset probabilities, reset commitments, credit grants, official global resets and updates to Codex and Shirotide.

### Your desktop companion

Enter pet mode with the paw button or Settings. Use its context menu or tray to return to the workspace. Squeezing opens or refreshes quotas; **clicking the bubble** switches to a GPT catchphrase, then closes it. Each bubble closes after seven seconds. Repeated pet clicks never open the workspace.

The pet supports spring squeezes, proportional native dragging, throws, screen-edge bounces and catching. Adjust size, pinning, bubbles and duck audio. Reduced motion is respected. Taskbar, tray and sidebar share mascot artwork; startup uses a local GIF with a static fallback.

### Third-party usage

The provider ledger reads local usage logs. Open a model card to see subscription, API and relay usage. Relay calls without a confirmed provider appear under Other relays. Unconfirmed traffic stays separate. Existing manual records remain on disk for reconciliation and no longer contribute to totals.

### Installation

1. Open [Release v2.2.1](https://github.com/Nahida728/gpt-quota-pet-Shirotide/releases/tag/v2.2.1).
2. Install `gpt-shirotide-2.2.1-setup-x64.exe`, or run `gpt-shirotide-2.2.1-portable-x64.exe` directly. Install to a dedicated directory, never a directory containing source code or personal files.
3. Install the official Codex Windows client and sign in. No API Key entry is required here.
4. Use the fixed 1200 × 800 DIP workspace, reduced only for smaller work areas. Drag its title space; configure pinning and close-to-tray behavior in Settings.
5. Upload or drop a background, adjust framing, opacity and blur, then apply to save.

Compare downloads against `SHA256SUMS-v2.2.1.txt` using `Get-FileHash -Algorithm SHA256`. Windows x64 and network access to OpenAI are required. API-key mode usually does not supply subscription quotas. An absent independent Reserve bucket stays unavailable.

### Reading the numbers

Account totals come from the Codex summary. Combined totals add attributed third-party calls from local logs. Model composition estimates the distribution of account usage from observed model weights. Local details cover readable active and archived records.

API-equivalent estimates use vendor pricing and context rules at the time of each call. Cached reads and writes are subsets of input. Missing rates leave token counts intact and mark costs incomplete. Cache hit rate is cached input divided by total input.

Average TPS divides timed text tokens by their combined output duration. Reasoning, tool calls, waits and disconnects are excluded. A dash means timing evidence is missing. Reasoning tokens count once within output. A ≥ symbol marks a lower bound.

Reset data comes from [Codex Reset](https://codex-reset.com/) and [Codex Reset Tracker](https://codexresettracker.com/). Announcements do not confirm a reset for your account. Forecasts remain hidden when stale or insufficiently sampled.

### Privacy, updates and development

Data stays in `%APPDATA%\codex-quota-monitor`. Branding preserves this directory. Keep `quota-state.json.archive` for recovery. The app does not upload conversations or expose credentials to its renderer. Network requests serve local Codex integration, public reset checkpoints and GitHub updates.

Stable builds accept stable releases only. Automatic and manual checks show release notes from GitHub. Select **Download** to see progress and transfer speed. Once the download finishes, restart manually or wait until observed tasks are idle. Codex tasks keep running.

Use `npm ci`, `npm start`, focused `node --test` checks and `npm run build -- --publish never`. Read [AGENTS.md](AGENTS.md) first. The update feed and GitHub announcement use the same [release notes](release-notes.md). Starting with 2.2.0, this project uses [MITNC-1.0](LICENSE). Third-party fonts, icons and [pet assets](docs/pet-assets.md) retain their respective licenses. See the [changelog](CHANGELOG.md).
