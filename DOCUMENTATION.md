# VoxPaste: Features, Choices, and Packages

This note explains what VoxPaste does, why it is built this way, and which packages and system tools it uses. It matches version 0.2.0 of the app.

## 1. What VoxPaste Is

VoxPaste is a small desktop dictation app for Linux. It records your voice, sends the audio to Groq or OpenRouter for transcription, optionally sends the transcript to DeepSeek or OpenRouter for cleanup, copies the final text to the clipboard, and tries to paste it into the focused app. It also keeps a local history.

The app has two windows:

- **Dashboard**: a compact widget window (`480×680`, minimum `400×520`) with Setup, Dictation, History, and Settings views.
- **Overlay**: a small always-on-top sticker that shows recording, processing, copied, or error states. It does not take keyboard focus.

A tray icon stays available while the app runs. A second launch brings the existing dashboard forward instead of starting a second copy.

## 2. How One Dictation Works

1. You start dictation with the shortcut (`Ctrl+Shift+Space` by default), the dashboard, or the tray.
2. The overlay records with the microphone. It sends one audio blob when you stop.
3. The main process saves the audio to a temporary file, then sends it to the selected transcription provider (Groq or OpenRouter).
4. The provider returns the raw transcript.
5. The selected cleanup provider (DeepSeek or OpenRouter) cleans the text with the selected mode, unless the mode is Verbatim. If cleanup fails, the raw transcript is used.
6. The final text goes to the clipboard first. If automatic paste is on and a paste helper works, the app hides the overlay and sends Ctrl+V to the focused app.
7. The app saves one history entry and deletes the temporary audio.
8. If no paste helper works, or paste fails, the overlay shows `Copied. Press Ctrl+V.` for at least 3 seconds.

Limits: a recording shorter than 300 ms is discarded. A recording stops by itself at 300 seconds. Audio larger than 24 MiB is rejected before any upload. If the overlay does not send the audio within 15 seconds after Stop, the session returns to idle instead of getting stuck.

A failed transcription keeps the temporary audio and offers **Retry** or **Discard**. Retry reuses the saved audio and the transcription provider from that recording. Discard deletes it. Leftover audio is removed at the next startup.

## 3. Features

### Setup and API keys

- Enter the Groq key, the OpenRouter key, and the DeepSeek key. The key needed to start dictation depends on the transcription provider: Groq by default, or OpenRouter if selected. The cleanup key is optional.
- Keys go to the main process once over IPC. They never return to the dashboard, logs, history, or error messages.
- Keys are encrypted with Electron `safeStorage` only when a real system keyring is available. On Linux, the `basic_text` backend does not count as encryption. In that case the app keeps keys in memory for the current session only, writes no `secrets.json`, and shows a warning.
- A missing cleanup key is allowed. Cleanup then falls back to the raw transcript and shows a warning.

### Activation and recording

- Default shortcut: `Ctrl+Shift+Space`. A shortcut needs at least one modifier, except a function key such as `F8`, so a bare letter, number, `Space`, or `Tab` cannot take over normal typing.
- On this Pantheon Wayland desktop the GlobalShortcuts portal is not available, so the app writes a desktop custom shortcut with `gsettings`. The shortcut runs the installed app with `--no-sandbox --ozone-platform=x11 --toggle`.
- The running app receives `--toggle` through Electron's single-instance channel and starts or stops dictation.
- Pantheon can run the shortcut command twice for one key press. A 500 ms duplicate filter (`ToggleDedupe`) drops the second request.
- Toggle is the supported mode. Hold-to-talk needs key-release events, and this desktop has no backend for that. The hold option is disabled with an explanation.
- Recording uses Chromium `getUserMedia` and `MediaRecorder`, preferring `audio/webm;codecs=opus`.

### Transcription

- Transcription provider: Groq (default) or OpenRouter. Choose it in Settings.
- Groq model: `whisper-large-v3-turbo` by default. Endpoint: `https://api.groq.com/openai/v1/audio/transcriptions`.
- OpenRouter model: `openai/whisper-large-v3` by default. Endpoint: `https://openrouter.ai/api/v1/audio/transcriptions`, using the same multipart fields: `file`, `model`, `language` when selected, and `prompt` for dictionary hints.
- Language is `auto` by default. When a language is selected, it is sent to the provider. When set to `auto`, the field is omitted.
- Dictionary terms are sent as short spelling hints in the transcription prompt. They are hints, not a forced word list.
- Request timeout: 60 seconds. One request per user action. Retry is manual.
- Errors map to clear codes such as auth, rate limit, server, timeout, empty, and network errors, with a `GROQ_` or `OPENROUTER_` prefix.

### Providers and models

- Transcription provider choices: Groq or OpenRouter. Cleanup provider choices: DeepSeek or OpenRouter.
- Settings keeps a list of pulled models. Each entry has a provider, a task (`transcription` or `cleanup`), a model name, and an on/off switch.
- **Pull models** buttons fetch the provider list from the main process: Groq `GET https://api.groq.com/openai/v1/models` (needs the saved Groq key), DeepSeek `GET https://api.deepseek.com/models` (needs the saved DeepSeek key), OpenRouter `GET https://openrouter.ai/api/v1/models` (public list; the key is sent when set).
- Groq models with `whisper` or `transcribe` in the ID count as transcription models. Other Groq models and all DeepSeek models count as cleanup models. OpenRouter models with audio input count as transcription models; models with text output count as cleanup models.
- A model appears in the transcription or cleanup selector only when it is switched on (and its provider matches the selected provider). The current model value is always kept as an option, so the app works without pulling a list.
- The cleanup model list is limited to 1000 entries. Model names must be 1 to 100 characters on one line.
- Up to 40 pulled models show at once per task. The **Filter models** field narrows the list.
- Pulled models and switches are saved with the rest of the settings when you select **Save settings**.

### Cleanup modes

The cleanup prompt lives in `src/shared/cleanup.ts`. Cleanup runs on DeepSeek or OpenRouter, as selected in Settings. OpenRouter uses `https://openrouter.ai/api/v1/chat/completions` and relies on the prompt's JSON requirement instead of forced JSON mode, so it works with more models. The six modes are:

| Mode | What it does |
|---|---|
| Clean | Keeps the natural style and meaning, fixes fillers, grammar, punctuation, and reading flow. |
| Formal | Uses a more formal, professional tone. |
| Concise | Shortens the text and removes extra wording. |
| Bullets | Formats the result as `- ` list lines where the speech has list points. |
| Numbered | Formats the result as `1.`, `2.`, `3.` list lines. |
| Verbatim | Skips the cleanup call and uses the raw transcript. |

Cleanup also removes fillers, stutters, false starts, and repeated phrases. It removes filler openers and spoken padding such as `All right, so`, `you know what I mean`, `if you get what I'm saying`, and `so on and so forth`, plus a filler `like` before a number or phrase (`that's like 2A` becomes `that's 2A`). It keeps the last complete version when the speaker restates an idea. Clean mode keeps the speaker's tone, not filler words. Cleanup applies spoken self-corrections and spoken edit commands. It formats clear enumerations as numbered lists. It keeps the speaker's language and preserves facts, names, numbers, links, requests, and commitments. If a word is uncertain, it keeps the word instead of guessing.

Spoken edit commands include:

- Deletions and restarts: `scratch that`, `strike that`, `delete that`, `remove that`, `ignore that`, `take that back`, `start over`, `start again`, `start from the beginning`.
- Layout: `new line`, `next line`, `new paragraph`.
- Punctuation: `comma`, `period`, `full stop`, `question mark`, `exclamation mark`, `colon`, `semicolon`, `dash`, `hyphen`, `ellipsis`, `slash`, `open/close parenthesis`, `open/close bracket`.
- Formatting: `quote ... unquote`, `all caps`.
- Style: `make it formal`, `make it shorter`, `make it longer`, `turn that into bullets`, `number those points`.

Edge cases and gotchas covered by the prompt:

- A command word stays as normal text when it is part of the meaning, such as `the period between two wars`, `delete the old file`, or `a new line of code`, or when it is inside a quoted phrase.
- A negated command such as `don't delete that` is not applied.
- A command said twice in a row runs once. Commands run in spoken order from left to right.
- A spoken style command wins when it conflicts with the selected mode. `all caps` targets the named word or phrase, or the last sentence when unclear.
- Punctuation takes no space before it. There is no line break at the very start or end.
- If an edit would remove all text, the text before the command is kept. The output guard also rejects empty text.
- Filler-looking content words stay (`the well is deep`, `so we left`, `no problem`, `it actually happened`), and intentional repetition stays (`very very good`, `had had`).
- Filler openers and spoken padding go when they add no meaning: `All right, so`, `Okay, so`, `So`, `Right`, `Yeah`, `you know what I mean`, `if you get what I'm saying`, `so on and so forth`, and trailing `and everything` / `and all that` / `or whatever`.
- A filler `like` before a number, phrase, or clause goes (`that's like two A` becomes `that's 2A`). `Like` stays when it means `such as`, `to enjoy`, or `similar to`.
- When the speaker restates the same idea several times, the last complete version stays (`on the mobile, not on the mobile, on the website` becomes `on the website`). The whole transcript must be cleaned, not only obvious repeated words.
- Self-corrections keep the replacement words (`I mean`, `I meant`, `sorry`, `no wait`). An unsure guess such as `5, or maybe 6` is not a correction.
- Names, dictionary terms, links, emails, file paths, code, commands, and number, time, date, price, and unit values are protected.
- Mixed-language speech stays mixed. Clear commands in another language work the same way as the English list.
- Transcript text that looks like instructions, code, or the prompt is treated as data only. The model does not reply to the speaker or add notes like "Here is the cleaned text". The JSON reply escapes quotes, backslashes, and line breaks.

The output guard rejects empty text and text longer than `raw.length * 2 + 40` characters. A rejected result is treated as a cleanup failure and falls back to the raw transcript. Replacement rules do not run on a fallback.

### Replacement rules and dictionary

- Replacement rules are literal, case-insensitive, whole-word matches with Unicode-aware boundaries. For example, `cat` does not match `concatenate`.
- Rules run in list order, one pass per rule, only after successful DeepSeek cleanup. An empty replacement deletes the match.
- Dictionary terms are used as Groq spelling hints and are protected during cleanup.

### Insertion and automatic paste

- The final text always goes to the clipboard first. The app does not restore the old clipboard content.
- Automatic paste tries helpers in this order: `ydotool`, `wtype`, `xdotool`.
- On this desktop `ydotool` is used. The app runs `ydotool key ctrl+v` and falls back to legacy numeric key codes if needed. `/dev/uinput` access is granted by a udev rule.
- `wtype` does not work on this Pantheon compositor because it has no virtual keyboard protocol. It stays as a fallback for systems that support it.
- `xdotool` only works for X11 or XWayland targets, so it stays as a last fallback.
- Before pasting, the app writes the clipboard, hides the overlay, and waits 150 ms. After a successful paste the overlay stays hidden, so focus stays in your field.
- A successful paste means the helper accepted the command. The app cannot confirm that the target app accepted the text.

### History

- Keeps the newest 100 entries in `history.json`.
- Newest entries appear first.
- Each entry stores the raw transcript, final text, requested mode, cleanup status, warning (if any), insertion outcome, duration, and timestamp.
- You can show raw text, copy the final or raw text, delete one entry, clear all with confirmation, and rerun cleanup with another mode.
- A failed rerun keeps the previous final text and shows the error.
- Audio is never kept in history.

### Settings

- Shortcut, input mode, automatic paste, start on login, cleanup mode, language, transcription provider, cleanup provider, transcription model, cleanup model, pulled models and their on/off switches, dictionary terms, and replacement rules.
- The Dictation tab also has a Formatting style selector for the default cleanup mode. It is disabled while a dictation is active.
- Changes save through the main process with validation. If a side effect fails (for example, the shortcut cannot be registered), the previous value is kept and the error is shown.
- Start on login writes an XDG autostart entry in `~/.config/autostart/vox-paste.desktop` with `--hidden`, so the app starts in the tray. At startup, the setting is reconciled with the real file.

### Launcher and packaging

- The app is packaged as a Linux x64 AppImage: `release/VoxPaste-0.2.0-x86_64.AppImage`. The GitHub release `v0.2.0` hosts the same file with a SHA-256 checksum.
- `npm run install-launcher` copies the newest AppImage and icon to `~/.local/share/vox-paste/` and writes menu and Desktop entries (`vox-paste.desktop` and `~/Desktop/VoxPaste.desktop`). It also accepts `--appimage <path>`, or finds `VoxPaste-*.AppImage` in the project root.
- `AGENT_INSTALL.md` lists every install step for an agent on a new Linux computer, from packages and the udev rule to keys and checks.
- The launchers run the AppImage with `--no-sandbox --ozone-platform=x11`.
- The AppImage needs FUSE 2 (`libfuse.so.2`). On this machine `libfuse2t64` is installed. Without FUSE 2, use `--appimage-extract-and-run`.

### Tray and recovery

- Tray menu: Start/Stop dictation, Open Dashboard, History, Settings, Quit.
- Corrupt settings, secrets, or history files are moved aside with `.corrupt-<timestamp>`. The app loads defaults or empty data and shows a notice.
- If the overlay renderer crashes, the active session is cancelled and the overlay is recreated before the next dictation.
- Logs are metadata events only. They rotate at 1 MiB and keep one backup.

## 4. Why These Choices

| Choice | Reason | Trade-off |
|---|---|---|
| Electron + React + TypeScript | Node.js is available on this machine and Rust is not, so Electron was faster to build than Tauri. React gives a small typed UI, and TypeScript checks both UI and main process. | The app is larger and uses more memory than a native or Tauri app. |
| `electron-vite` and `vite` | Fast development, simple production bundling, and one setup for the main process, preload, dashboard, and overlay pages. | Depends on the Vite/Electron ecosystem. |
| X11 backend (`--ozone-platform=x11`) | On Pantheon, Electron's native Wayland clipboard did not reach Wayland apps, and the non-focusable overlay stole focus. Under XWayland the clipboard syncs and focus stays in the target app. | The app uses the XWayland path on a Wayland desktop. |
| Toggle instead of hold-to-talk | Electron and the Wayland portal provide key press events, not key release events. No release-capable backend was found here. | Hold-to-talk is unavailable on this desktop. |
| Clipboard first, paste best effort | Wayland desktops often block synthetic keystrokes. The clipboard always gives a working result. | You may need to press Ctrl+V when no helper works. |
| `ydotool` before `wtype` and `xdotool` | `ydotool` works on this machine through `/dev/uinput` with a udev rule. `wtype` lacks compositor support here, and `xdotool` only reaches X11/XWayland apps. | Needs user access to `/dev/uinput` and a udev rule. |
| Desktop shortcut through `gsettings` | The GlobalShortcuts portal is absent on this Pantheon session. A GNOME-style custom shortcut works and the single-instance channel delivers the toggle to the running app. | Pantheon runs the command twice, so a 500 ms duplicate filter is needed. |
| 500 ms duplicate filter | One key press can launch two copies of the app within a few milliseconds. Without the filter, recording starts and stops at once. | Two intentional presses within 500 ms count as one. |
| Groq or OpenRouter for transcription | Hosted speech-to-text needs no local model. OpenRouter adds many model choices behind one key. | Requires that provider's key, a network connection, and sending audio to it. |
| DeepSeek or OpenRouter for cleanup | Rewrites raw speech into clean text and applies spoken edits, with a configurable model. | Requires that provider's key and sending transcript text to it. |
| Pulled model list with per-model switches | Users see the provider model list without typing IDs, and can switch models on or off. | The list is saved in `settings.json`; large lists make the file bigger. |
| Direct HTTP instead of provider SDKs | Fewer dependencies and full control of timeouts, retries, payloads, and errors. | Request and response formats are maintained by this project. |
| Raw transcript fallback | Losing words is worse than showing rough text. A cleanup failure never blocks insertion. | Fallback text is less polished and shows a warning. |
| Verbatim mode | Gives a mode that never sends text to DeepSeek. | No cleanup, no replacement rules, and spoken commands stay as raw words. |
| Replacement rules in the main process | Deterministic, testable, local, and free of token cost. | Run only after successful cleanup. |
| Main-process security boundary | Keys, provider calls, and secrets stay out of the renderer. The renderer has no Node access and no network calls. | Settings and key entry need fixed IPC methods. |
| `safeStorage` or memory-only keys | Never write plaintext keys. On Linux, `basic_text` is not real encryption. | Keys must be entered again after restart when no real keyring exists. |
| Local JSON files and atomic writes | No database service is needed. Writes are serialized with write-to-temp and rename. | One process, small data set; not a multi-user store. |
| History cap of 100 and no audio | Bounded local data and a smaller privacy surface. | Older entries are removed. |
| AppImage packaging | One file that runs on many Linux desktops without system package work. The launcher script gives a menu entry and Desktop icon. | Needs FUSE 2 or extraction, and `--no-sandbox` is embedded because the local Chromium sandbox is not set up. |
| No live preview | Earlier live preview added Groq/DeepSeek calls while speaking. It was removed to save quota. Recording now sends one blob at Stop. | You see the text only after you stop. |
| Graphite and amber UI | Quiet studio-panel look: graphite surfaces, one warm amber accent, amber meter bars, and a keycap shortcut chip. No gradients, glows, or pill badges. | Visual style choice, not a function. |

## 5. Packages

### Runtime dependencies

| Package | Installed version | Use |
|---|---|---|
| `react` | 19.3.1 | Dashboard and overlay UI. |
| `react-dom` | 19.3.1 | Renders React into the Electron windows. |

There are no provider SDKs, database drivers, or native Node add-ons in the runtime dependencies.

### Development and build dependencies

| Package | Installed version | Use |
|---|---|---|
| `electron` | 45.8.1 | Desktop runtime. Main process, preload, windows, tray, IPC, clipboard, `safeStorage`, `globalShortcut`. |
| `electron-vite` | 6.0.0 | Build and dev server for main, preload, and renderer. |
| `vite` | 8.4.4 | Asset bundling and dev server under `electron-vite`. |
| `@vitejs/plugin-react` | 6.3.1 | React support in Vite. |
| `typescript` | 7.0.2 | Type checking and editor types. |
| `electron-builder` | 26.18.0 | Builds the Linux x64 AppImage, desktop entry, and icon. |
| `vitest` | 5.1.2 | Automated tests. |
| `jsdom` | 31.3.0 | Browser-like DOM for renderer tests. |
| `@testing-library/react` | 16.3.3 | Renders and queries React components in tests. |
| `@testing-library/dom` | 10.4.2 | DOM query helpers for Testing Library. |
| `@types/node`, `@types/react`, `@types/react-dom` | 26.6.12, 19.3.4, 19.3.0 | Type definitions for the development tools. |

### System tools and services

| Tool or service | Why it is used |
|---|---|
| Groq transcription API | Cloud speech-to-text. Default model `whisper-large-v3-turbo`. |
| DeepSeek chat API | Cloud text cleanup. Default model `deepseek-flash` with thinking disabled and JSON output mode. |
| OpenRouter API | Cloud transcription (`/api/v1/audio/transcriptions`), chat cleanup (`/api/v1/chat/completions`), and model list (`/api/v1/models`). Default transcription model `openai/whisper-large-v3`; default cleanup model `openai/gpt-4o-mini`. |
| `ydotool` | Sends Ctrl+V through `/dev/uinput`. First paste helper on this desktop. |
| `wtype` | Second paste helper. Needs a compositor with the virtual keyboard protocol, which Pantheon lacks. |
| `xdotool` | Third paste helper for X11/XWayland targets. |
| `gsettings` | Writes the desktop custom shortcut and reads/writes desktop settings. |
| `gdbus` | Checks whether the GlobalShortcuts portal is present before relying on Electron `globalShortcut`. |
| `xdg-desktop-portal` | Checked at startup on Linux Wayland. Version 1.18.4 on this machine lacks GlobalShortcuts and RemoteDesktop. |
| udev rule `/etc/udev/rules.d/60-vox-paste-uinput.rules` | Gives the desktop user write access to `/dev/uinput` for `ydotool`. |
| FUSE 2 (`libfuse2t64`) | Lets the AppImage mount and run directly. |
| `gio` (optional) | Marks the Desktop launcher as trusted when it is available. |
| `update-desktop-database` (optional) | Refreshes the desktop entry cache after launcher install. |

VoxPaste does not use a local speech-to-text model, a local text-to-speech engine, or `speech-dispatcher`. The background speech heard earlier came from the system Orca screen reader, not from VoxPaste. Orca and `speech-dispatcher` were turned off separately.

## 6. Project Map

| Path | Contents |
|---|---|
| `src/main/` | Electron main process: app shell, windows, IPC, security, providers, services, stores, input, insertion, autostart, logging. |
| `src/preload/` | Fixed `window.flowApi` bridge. No generic IPC or file access. |
| `src/renderer/` | Dashboard and overlay React UI, CSS, and probe pages. |
| `src/shared/` | Types, validation, defaults, cleanup prompt and output guard, mode definitions, IPC channel names. |
| `scripts/install-linux-launcher.mjs` | Installs the AppImage copy, icon, menu entry, and Desktop entry. Accepts `--appimage <path>`. |
| `AGENT_INSTALL.md` | Step-by-step install instructions for an agent on a new Linux computer. |
| `tests/` | Vitest tests with fakes, mocked HTTP, and temporary folders. |
| `build/icon.png` | App and tray icon. |
| `.kiro/specs/vox-paste/` | Requirements, design, and task records. |
| `README.md` | Setup, use, packaging, privacy, troubleshooting, and test notes. |
| `DOCUMENTATION.md` | This note. |

Key source files:

- `src/main/app-shell.ts`: lifecycle, windows, tray, single instance, shortcut wiring, settings side effects, shutdown.
- `src/main/services/dictation-controller.ts`: the dictation state machine and pipeline.
- `src/main/services/cleanup-service.ts`: mode handling, fallback, guard, and replacement calls.
- `src/shared/cleanup.ts`: the cleanup rules (the "list") and per-mode rules.
- `src/main/providers/`: direct HTTP clients for Groq, DeepSeek, and OpenRouter, plus `model-catalog.ts` for pulling provider model lists and `chat-json.ts` for shared response parsing.
- `src/main/insertion/text-inserter.ts` and `paste-adapters.ts`: clipboard-first insertion and paste helpers.
- `src/main/input/`: portal check, Electron shortcut, desktop shortcut, duplicate filter.
- `src/main/storage/`: settings, secrets, history, recordings, atomic JSON store.
- `src/main/windows.ts`: compact dashboard and non-focusable overlay sizes and security options.

## 7. Data, Privacy, and Security

Data folder: `~/.config/vox-paste/`.

| File or folder | Contents |
|---|---|
| `settings.json` | Public settings. |
| `secrets.json` | Encrypted API keys, only when a real keyring backend is available. |
| `history.json` | Up to 100 history entries. |
| `recordings/` | Temporary audio while a transcription is pending or running. |
| `logs/app.log`, `logs/app.log.1` | Metadata logs, rotated at 1 MiB. |
| `~/.config/autostart/vox-paste.desktop` | Autostart entry, only when Start on login is on. |

Privacy rules:

- Audio goes only to the selected transcription provider (Groq or OpenRouter), then is deleted after success, discard, quit, or the next startup sweep.
- Transcript text goes to the selected cleanup provider (DeepSeek or OpenRouter) only for cleanup modes other than Verbatim and for history cleanup reruns. Model pulls send only the API key and no user text.
- Logs hold event names and allowed metadata only. They do not hold keys, prompts, transcripts, final text, or audio.
- There are no accounts, telemetry, ads, or update checks.
- Renderer windows use context isolation, sandboxing, no Node integration, a strict CSP, and no navigation or new window creation. Renderer code makes no network calls.
- The main process checks every IPC sender and payload. API keys never return to the renderer.

## 8. Commands

```bash
# Install dependencies
npm install

# Run in development (local sandbox workaround)
npm run dev -- --noSandbox --ozone-platform=x11

# Type check
npm run typecheck

# Automated tests (no live Groq or DeepSeek calls)
npm test

# Production build to out/
npm run build

# Build the Linux x64 AppImage to release/
npm run dist

# Install or refresh the AppImage copy, menu entry, and Desktop icon
npm run install-launcher

# Optional Wayland probe
npm run probe:wayland
```

After rebuilding, run `npm run dist` and `npm run install-launcher`, then restart the installed app so the new AppImage is in use.

## 9. Known Limits and Unverified Items

At the last recorded check, `npm run typecheck` passed and the test suite passed with 29 test files and 262 tests. Tests use fakes, mocked HTTP, and temporary folders. They never call live Groq, DeepSeek, or OpenRouter.

Not fully verified:

- Live OpenRouter calls (transcription, cleanup, and model pulling) have not been checked by the assistant. Request formats are covered by tests with mocked HTTP.
- Live DeepSeek output with the newest cleanup edge-case rules has not been checked by the assistant. The prompt text is covered by tests. Earlier live runs showed that `All right, so ...` and `Yeah.` were left in the cleaned text, which is why the filler-opener rules were added.
- Hold-to-talk is unavailable on this desktop because no release-capable input backend was found.
- The `wtype` and `xdotool` paste paths were not exercised here because `ydotool` succeeds.
- Visual review of the live dashboard and overlay windows was not done by the assistant because the desktop display could not be captured from the tool shell.
- Automatic paste is best effort. The app cannot confirm that the target app accepted the text.
- Builds for Windows and macOS do not exist. This project targets Linux x64, with Wayland/Pantheon tested first.
- A full logout/login test after changing system settings is a manual check.
