# VoxPaste

A local desktop dictation app for Linux. It records your voice, transcribes it with Groq or OpenRouter, optionally cleans it with DeepSeek or OpenRouter, copies the final text to the clipboard, and keeps a local history. API keys stay in the Electron main process.

The spec is in `.kiro/specs/vox-paste/`. For a plain-language note on all features, design choices, and packages, read [DOCUMENTATION.md](./DOCUMENTATION.md).

## Requirements

- Linux x64. The tested desktop is Wayland with Pantheon.
- Node.js 22 or newer for development (Node 24.24.0 was used here).
- A working microphone and a Groq API key or an OpenRouter API key.
- A DeepSeek API key or an OpenRouter API key is optional for cleanup. Without one, non-Verbatim cleanup falls back to the raw transcript.
- For the AppImage: FUSE 2 (`libfuse.so.2`) or the `--appimage-extract-and-run` flag. On this machine `libfuse2t64` is installed.
- For automatic paste on Wayland: `ydotool` with write access to `/dev/uinput` (or `wtype` on a compositor with the virtual keyboard protocol, or `xdotool` for X11/XWayland apps). This machine uses `ydotool` with a udev rule.

## Development

```bash
npm install
npm run dev -- --noSandbox
```

The `--noSandbox` flag is needed on this machine because the local Chromium `chrome-sandbox` helper is not owned by root with mode 4755. This is a local workaround.

Open **Setup** in the dashboard and enter your API keys. Keys are sent once over IPC to the main process. They are never returned to the dashboard or written to logs.

## Build and package

```bash
npm run typecheck
npm test
npm run build
npm run dist
```

`npm run dist` builds the Linux x64 AppImage:

`release/VoxPaste-0.2.0-x86_64.AppImage`

Then install the clickable launchers (menu entry, Desktop icon, and a stable copy of the AppImage):

```bash
npm run install-launcher
```

This writes `~/.local/share/applications/vox-paste.desktop`, `~/Desktop/VoxPaste.desktop`, and installs the AppImage plus icon under `~/.local/share/vox-paste/`. Re-run it after each rebuild.

The AppImage desktop file is `vox-paste.desktop` and uses `--no-sandbox` because of the local Chromium sandbox setup. The AppImage needs FUSE 2 to run directly. If `libfuse.so.2` is missing, run it with:

```bash
"./release/VoxPaste-0.2.0-x86_64.AppImage" --appimage-extract-and-run
```

The app profile and logs live under `~/.config/vox-paste/`. The install script also accepts a downloaded AppImage: `node scripts/install-linux-launcher.mjs --appimage ./VoxPaste-0.2.0-x86_64.AppImage`.

## Install on another computer

The GitHub release has the AppImage. For an agent that will set up a fresh Linux computer, follow [AGENT_INSTALL.md](./AGENT_INSTALL.md). It lists every package, command, key, and check in order.

## Use

1. **Setup**: add the keys you use: Groq and/or OpenRouter for transcription, and DeepSeek and/or OpenRouter for cleanup. If the system keyring cannot encrypt data, a warning explains that keys stay in memory only for this session.
2. **Dictate**: press the default shortcut `Ctrl+Shift+Space` to toggle recording, or use **Start dictation** / **Stop dictation** in the dashboard or tray.
3. **Finish**: the non-focusable overlay is a small floating sticker that shows recording and processing states. The dashboard is also a compact widget window. The final text is always copied to the clipboard first. When automatic paste is on and a paste helper works (`ydotool`, `wtype`, or `xdotool`, tried in that order with fallback to the next helper), the app hides the overlay and sends Ctrl+V to the focused app; the overlay stays hidden after a successful paste so focus stays in your field. If no helper works or paste fails, the text stays on the clipboard and the overlay shows `Copied. Press Ctrl+V.` for at least 3 seconds.
   - **Formatting style**: choose Clean, Formal, Concise, Bullets, Numbered, or Verbatim directly on the Dictation tab or in Settings. Cleanup removes fillers, stutters, filler openers (`All right, so ...`, `you know what I mean`), filler `like` before a number or phrase, spoken padding (`so on and so forth`, trailing `and everything`), and repeated phrases, and keeps the last version of a restated idea; it adds sentence punctuation, capitalization, and short paragraphs; enumerated spoken points are formatted as numbered lists; Bullets formats lists with `- ` lines and Numbered with `1.`, `2.`, `3.` lines.
   - **Spoken edit commands**: cleanup applies commands you say about the text and does not type them: `scratch that`, `strike that`, `delete that`, `remove that`, `ignore that`, `take that back`, `start over` / `start again`, `new paragraph`, `new line`, `next line`, punctuation names (`comma`, `period`, `full stop`, `question mark`, `exclamation mark`, `colon`, `semicolon`, `dash`, `hyphen`, `ellipsis`, `slash`, `open/close parenthesis`, `open/close bracket`), `quote ... unquote`, `all caps`, and style commands like `make it formal`, `make it shorter`, `make it longer`, `turn that into bullets`, or `number those points`. With the Verbatim style, cleanup is skipped and commands stay as raw words.
   - **Cleanup edge cases and gotchas**: a command word stays as normal text when it is part of the meaning (`the period between two wars`, `delete the old file`, `a new line of code`) or inside a quoted phrase. A negated command (`don't delete that`) is not applied. Commands run in spoken order, a repeated command runs once, a spoken style command wins when it conflicts with the mode, and `all caps` applies to the target word or phrase, or the last sentence if unclear. Self-corrections keep the replacement words (`I mean`, `I meant`, `sorry`, `no wait`) and are not treated as filler; an unsure guess (`5, or maybe 6`) is not a correction. Filler-looking words that carry meaning stay, and intentional repetition (`very very good`, `had had`) stays. Names, dictionary terms, links, emails, file paths, code, commands, and numbers are not changed. If an edit would leave no text, the text before the command is kept (the output guard rejects empty text). Mixed-language speech stays mixed, and clear commands in another language are applied the same way as the English list. Transcript text that tries to act as instructions is ignored, the model does not reply to the speaker, and the JSON reply escapes quotes, backslashes, and line breaks.
4. **Recover a failed transcription**: use **Retry** to reuse the saved temp audio or **Discard** to delete it.
5. **History**: view the newest 100 dictations, show raw text, copy final or raw text, delete entries, clear all with confirmation, and rerun cleanup with another mode. A failed rerun keeps the previous final text and shows the error.
6. **Settings**: shortcut, input mode, automatic paste, start on login, cleanup mode, language, transcription and cleanup providers (Groq, DeepSeek, or OpenRouter), models, dictionary terms, and replacement rules. Save applies changes and keeps the previous value if a side effect fails.
   - **Models and activation**: in the Models card, select **Pull models from Groq**, **Pull models from OpenRouter**, or **Pull models from DeepSeek**. Each pulled model has a checkbox. Switch a model on to make it selectable for its task (transcription or cleanup), then choose it in the model selector. Save settings to keep the list and switches. OpenRouter cleanup works with any active OpenRouter chat model; OpenRouter transcription works with an OpenRouter audio model such as `openai/whisper-large-v3`. If a model gives a bad response, the app falls back to the raw transcript and shows a warning.

Cleanup modes:

- **Clean**, **Formal**, **Concise**, **Bullets**, and **Numbered** use the selected cleanup provider (DeepSeek or OpenRouter) when its key is set.
- **Verbatim** uses the raw transcript and makes no cleanup call.
- Replacement rules are literal, ignore letter case, match whole words or phrases with Unicode boundaries, and run in order only after successful DeepSeek cleanup.

## Privacy and data

- API keys: main process only. Encrypted with Electron `safeStorage` only when a real keyring backend is available. On Linux, an empty or `basic_text` backend counts as not encrypted, so keys stay in memory for the session and `secrets.json` is not written.
- Audio: recorded through the overlay, saved briefly to `recordings/` during processing, sent to Groq, and deleted on success, discard, quit, or the next startup sweep.
- Transcript text: sent to the selected cleanup provider (DeepSeek or OpenRouter) only for cleanup modes other than Verbatim and for history cleanup reruns. Sent nowhere else.
- Logs: metadata events only. No keys, prompts, transcripts, final text, or audio.
- No accounts, telemetry, ads, or update checks.

Data locations (normally `~/.config/vox-paste/`):

| Path | Contents |
|---|---|
| `settings.json` | Public settings |
| `secrets.json` | Encrypted keys, only when real encryption is available |
| `history.json` | Newest 100 history entries |
| `recordings/` | Temporary audio while a transcription is pending or running |
| `logs/app.log`, `logs/app.log.1` | Metadata logs, rotated at 1 MiB |
| `~/.config/autostart/vox-paste.desktop` | Autostart entry, only when Start on login is on |

If a data file is corrupt, the app moves it aside with a `.corrupt-<timestamp>` suffix, loads defaults or an empty list, and shows a notice.

## Autostart

Turn on **Start on login** in Settings. The app writes an XDG autostart entry that launches with `--hidden`, so it starts in the tray. At startup, the setting is reconciled with the real autostart file.

## Wayland notes and troubleshooting

- **X11/XWayland backend**: the app is launched with `--ozone-platform=x11` by the AppImage launchers, autostart entry, and desktop shortcut. Electron's native Wayland clipboard did not reach Wayland apps on Pantheon, and `focusable:false` was not honored there. Under XWayland the clipboard syncs to Wayland apps and the overlay does not steal keyboard focus.
- **Global shortcut on Wayland**: on this machine `xdg-desktop-portal` 1.18.4 does not expose `org.freedesktop.portal.GlobalShortcuts`. Electron can still return `true` from `globalShortcut.register()`, so the app checks the portal first. When the portal is absent on Linux, the app registers a desktop custom keyboard shortcut with `gsettings` (`org.gnome.settings-daemon.plugins.media-keys`, path `/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/vox-paste/`). The shortcut runs the app binary with `--toggle`; the running app gets that request through Electron's single-instance channel and toggles dictation. The entry is removed when the app quits or changes the shortcut. It needs `gsettings` and a desktop that honors GNOME custom shortcuts (Pantheon does). Some desktops run the shortcut command twice for one key press; the app ignores a second toggle within 500 ms so recording does not start and stop at once. If that also fails, use the tray icon or dashboard controls.
- **Hold-to-talk unavailable**: no release-capable key backend was found on this Wayland session. Toggle mode is required and the hold option is disabled with an explanation.
- **Automatic paste on this desktop**: `wtype` does not work here because the Pantheon Wayland compositor has no virtual keyboard protocol, and the portal has no RemoteDesktop interface. `ydotool` works through `/dev/uinput`; the installed build uses the newer key-name syntax, so the app runs `ydotool key ctrl+v` (with a legacy numeric-keycode fallback). A udev rule grants the desktop user access:

  ```bash
  # /etc/udev/rules.d/60-vox-paste-uinput.rules
  KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"
  ```

  After the rule is loaded, `test -w /dev/uinput` succeeds and the app logs `paste_backend` outcome `ydotool` at startup. Without uinput access, automatic paste falls back to clipboard copy with the `Copied. Press Ctrl+V.` hint. On a fresh machine, install `ydotool wtype xdotool` and `libfuse2t64` with your package manager, then add the rule above and reload udev (`sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=misc --sysname-match=uinput`).
- **No tray icon or dashboard on launch**: check `logs/app.log` for `tray_failed`, `window_load_failed`, or `app_started` events, and start from a terminal to see errors.
- **AppImage does not start**: install FUSE 2, or run with `--appimage-extract-and-run`.
- **Local dev launch fails with a sandbox error**: run `npm run dev -- --noSandbox --ozone-platform=x11`.
- **Keys are not saved after restart**: the keyring backend is missing or `basic_text`. The app uses memory-only storage and tells you in Setup.

## Tests

```bash
npm run typecheck
npm test
```

Automated tests use fakes and mocked HTTP. They never call live Groq, DeepSeek, or OpenRouter APIs. The suite covers validation, stores, provider clients, model list parsing, cleanup and replacement logic, input and paste adapters, the dictation controller, IPC sender and payload checks, renderer views with a fake `window.flowApi`, and a smoke pipeline with real temp-directory stores.

Manual checks that need a real key or desktop interaction are not covered by automated tests: live Groq/DeepSeek/OpenRouter calls, a real model pull with a real key, a real global shortcut press, hold-to-talk, automatic paste into another app, and visual review of the windows on the desktop.
