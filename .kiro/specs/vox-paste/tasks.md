# Implementation Plan

## Document Control

| Field | Value |
|---|---|
| Feature | VoxPaste |
| Status | Complete for version 1; manual limits recorded |
| Date | 2026-12-18 |
| Requirements | [requirements.md](./requirements.md) |
| Design | [design.md](./design.md) |
| Progress | 44 of 44 subtasks completed |
| Current task | All task groups complete. See Final Results and Completion Log. |

## How to Track and Run This Plan

- Read all three spec files before starting work.
- Work on one subtask at a time. Do not start the next subtask until the current one passes its checks.
- When starting a subtask, set its status to `in progress`. When it passes, change `[ ]` to `[x]` and set its status to `completed`.
- A top-level task is complete only when all of its subtasks are complete.
- Stop after each top-level task group for user review, unless the user says to continue without stopping.
- Update the progress table and the "Current task" field at each stop.
- Requirement references use `Requirement.Criterion`, for example `2.4` means Requirement 2, criterion 4.
- Automated tests must not call live Groq or DeepSeek APIs. Live checks need user-provided keys and are reported as verified or not verified in the final result.

Status legend: `[ ]` = not started or in progress (see status label); `[x]` = completed.

## Progress Summary

| # | Task group | Subtasks | Done | Status |
|---|---|---|---|---|
| 1 | Project foundation | 4 | 4 | completed |
| 2 | Wayland spike, input, and text insertion | 4 | 4 | completed |
| 3 | Local persistence and secrets | 5 | 5 | completed |
| 4 | Provider clients and cleanup logic | 5 | 5 | completed |
| 5 | Dictation controller | 5 | 5 | completed |
| 6 | User interface and tray | 6 | 6 | completed |
| 7 | Packaging, verification, and guide | 4 | 4 | completed |
| 8 | Follow-up features | 5 | 5 | completed (8.2 removed by 9.5) |
| 9 | Stability, paste, and formatting fixes | 6 | 6 | completed |
| | **Total** | **44** | **44** | **completed** |

## Tasks

- [x] 1. Project foundation — Status: completed
  - [x] 1.1 Initialize the Electron, React, and TypeScript workspace with `electron-vite`, strict TypeScript, and scripts for dev, build, typecheck, and test. Add empty dashboard and overlay entry points. — Status: completed
    - Create `package.json`, TypeScript configs, `electron.vite.config.ts`, and folder layout from design Section 4.
    - Add `.gitignore` entries for build output, local data, and `.env` files. Do not add any real key.
    - _Requirements: 9.3_
  - [x] 1.2 Configure the secure window and preload baseline: context isolation, sandbox, Node integration off, production CSP, navigation and new-window denial, typed `window.flowApi` skeleton, and single-instance lock. — Status: completed
    - Keep renderer code free of Node and network access.
    - Add a test or build check that the preload exposes only fixed methods.
    - _Requirements: 8.4, 8.5_
  - [x] 1.3 Define shared domain types, cleanup mode definitions, default settings, and validators for settings, dictionary terms, replacement rules, and worker payload limits. — Status: completed
    - Keep types and validation independent of Electron so both UI and main process can use them.
    - _Requirements: 5.1, 5.3, 7.4, 8.4_
  - [x] 1.4 Add a whitelisted metadata logger with a 1 MiB cap, one rotated backup, and unit tests proving keys, prompts, transcripts, final text, and audio are rejected or omitted. — Status: completed
    - _Requirements: 8.3, 2.7, 7.7_

- [x] 2. Wayland spike, input, and text insertion — Status: completed
  - [x] 2.1 Add a debug probe that tests Electron global shortcut registration with the portal feature, key-release detection for hold-to-talk, paste helpers (`wtype`, `ydotool`, `xdotool`), and microphone capture with `MediaRecorder`. Record real results in design Section 7.3 and choose the adapters to keep. — Status: completed
    - Do not assume any helper is installed or works. Record failures and exact limits.
    - Keep the probe out of normal startup.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 4.2, 8.7_
  - [x] 2.2 Implement `InputService` and backend adapters selected by the spike. Support toggle registration, hold-to-talk only where release events work, registration failure reporting, capability reporting, unregister, and re-registration when settings change. — Status: completed
    - Default to toggle mode. Disable hold mode when unsupported and return a clear reason.
    - Do not add a native hook unless Task 2.1 proves it is needed and functional.
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  - [x] 2.3 Implement `TextInserter` with clipboard write, cached paste adapter probe, automatic paste when allowed, success/failure classification as `pasted` or `copied`, and copy-only fallback. — Status: completed
    - Do not restore previous clipboard content.
    - Return a failure if clipboard write itself fails.
    - _Requirements: 4.1, 4.2, 4.3, 4.5, 4.6_
  - [x] 2.4 Add tests for input backend selection, failed registration, unsupported hold mode, paste adapter selection, successful paste command, failed paste command, disabled paste, and clipboard write failure using fakes. — Status: completed
    - _Requirements: 1.3, 1.4, 4.2, 4.3, 4.6_

- [x] 3. Local persistence and secrets — Status: completed
  - [x] 3.1 Implement `JsonFileStore` with serialized atomic writes and corrupt-file backup recovery. Add tests for writes, concurrent updates, corrupt JSON, and unreadable files. — Status: completed
    - _Requirements: 6.6, 7.5, 8.6_
  - [x] 3.2 Implement `SecretStore` with Electron `safeStorage` when a real backend is available and memory-only fallback otherwise. Add IPC handlers for set, clear, and status that never return key values, plus tests for both storage modes. — Status: completed
    - Treat Linux `basic_text` as not encrypted.
    - Ensure `secrets.json` is not written in memory-only mode.
    - _Requirements: 7.2, 7.3, 7.7_
  - [x] 3.3 Implement `SettingsStore` with defaults, shared validation, patch updates, persistence, change events, and rollback when a side effect fails. Add tests for valid updates, invalid updates, and restart persistence. — Status: completed
    - _Requirements: 7.4, 7.5, 5.1, 5.3_
  - [x] 3.4 Implement the Linux XDG autostart manager and connect it to the start-on-login setting. Add tests for creating, updating, removing, quoting the executable path, and handling write failure. — Status: completed
    - _Requirements: 7.6_
  - [x] 3.5 Implement `HistoryStore` with add, update, delete, clear, list, the 100-entry cap, atomic persistence, corruption recovery, and tests. — Status: completed
    - Keep newest entries and remove the oldest first.
    - Rerunning cleanup updates an entry without changing its position.
    - _Requirements: 6.1, 6.2, 6.4, 6.5, 6.6, 6.7_

- [x] 4. Provider clients and cleanup logic — Status: completed
  - [x] 4.1 Confirm the current Groq transcription request format and model ID, then implement `GroqClient`: multipart upload, model, optional language, dictionary prompt, 60-second timeout, response validation, sanitized error mapping, and mocked-fetch tests. — Status: completed
    - Default is `whisper-large-v3-turbo` (Groq docs checked 2026-12-17); keep it configurable.
    - Enforce the 24 MiB limit in the client as a final guard.
    - _Requirements: 2.1, 2.2, 2.4, 2.7, 8.1, 8.2_
  - [x] 4.2 Confirm the current DeepSeek chat request format and model ID, then implement `DeepSeekClient`: JSON output request, response extraction and JSON parsing, 20-second timeout, one retry for network errors or HTTP 5xx, no retry for 4xx, sanitized errors, and mocked-fetch tests. — Status: completed
    - Default is `deepseek-flash` (DeepSeek docs checked 2026-12-17; legacy `deepseek-chat` was discontinued on 2026-07-24); keep it configurable. Requests send `thinking: { type: 'disabled' }`.
    - Accept raw JSON or one fenced JSON block with a non-empty `text` string.
    - _Requirements: 3.1, 3.4, 3.5, 8.1, 8.2_
  - [x] 4.3 Implement cleanup prompt builders and the output guard for all cleanup modes, dictionary terms, data-only transcript framing, and the `2 * raw.length + 40` limit. Add snapshot-style tests for prompt content and guard boundaries. — Status: completed
    - _Requirements: 3.1, 3.2, 3.3, 3.6, 5.2_
  - [x] 4.4 Implement `ReplacementEngine` with ordered, case-insensitive, whole-word, literal rules, Unicode-aware boundaries, empty replacement support, no same-rule reprocessing, and tests for regex characters, Unicode, overlapping rules, and boundaries. — Status: completed
    - _Requirements: 5.3, 5.4, 5.6_
  - [x] 4.5 Implement `CleanupService` for applied cleanup, Verbatim skip, missing-key fallback, error fallback, guard failure fallback, replacement application only on success, and warnings. Add tests for every path. — Status: completed
    - _Requirements: 3.1, 3.2, 3.4, 3.5, 3.6, 3.7, 5.2, 5.4, 5.6_

- [x] 5. Dictation controller — Status: completed
  - [x] 5.1 Implement the controller state machine, session ID guard, start checks, 300 ms minimum, 300 s auto-stop, 24 MiB limit, duplicate and stale event rejection, and quit cleanup. Add fake-timer unit tests for boundaries. — Status: completed
    - Check Groq key before recording starts.
    - Return clear errors for microphone denial, capture failure, missing key, too-short audio, and oversized audio.
    - _Requirements: 1.1, 1.5, 1.6, 1.7, 1.8, 1.9, 2.3, 8.6_
  - [x] 5.2 Implement `RecordingStore` and the main pipeline: save temp audio, transcribe, clean or fall back, insert, save history, and delete temp audio on success. Add integration tests with fake providers and real temp-directory stores. — Status: completed
    - _Requirements: 2.1, 2.2, 2.5, 4.1, 6.1, 6.5_
  - [x] 5.3 Implement the pending transcription failure flow: expose Retry and Discard, reuse the saved file on Retry, reject Retry when the file is gone, delete on Discard, and sweep temp recordings at startup. Add tests for each path. — Status: completed
    - _Requirements: 2.4, 2.5, 2.6, 8.7_
  - [x] 5.4 Implement history cleanup reruns without audio: apply a new mode to stored raw text, update the existing entry on success, set raw text for Verbatim, and keep the previous final text on failure. Add tests for success, failure, missing key, and Verbatim. — Status: completed
    - _Requirements: 3.2, 3.8, 6.3, 6.5_
  - [x] 5.5 Add controller integration tests for DeepSeek fallback, paste fallback, clipboard failure, history save failure, corrupt stores, late provider results, and quit during recording. Fix any failures found. — Status: completed
    - _Requirements: 2.4, 3.4, 4.3, 4.6, 6.6, 8.6_

- [x] 6. User interface and tray — Status: completed
  - [x] 6.1 Build the dashboard shell and typed bridge to `window.flowApi`, with Setup, Dictation, History, and Settings views plus loading, empty, and error states. Add accessible labels for every control. — Status: completed
    - _Requirements: 7.1, 9.1_
  - [x] 6.2 Build the non-focusable overlay window with microphone capture, level meter, timer, recording and processing states, result or clipboard hint, errors, Retry and Discard controls, and a Start/Stop button. — Status: completed
    - Show the clipboard hint for at least 3 seconds.
    - Use an opaque dark pill fallback if transparency is unreliable.
    - _Requirements: 1.1, 1.2, 1.5, 1.6, 1.9, 2.4, 3.4, 4.3, 4.4_
  - [x] 6.3 Build the tray icon and menu with Start/Stop dictation, Open Dashboard, History, Settings, and Quit. Reflect active state in the menu label and tooltip. — Status: completed
    - Tray Start/Stop must still work when no global shortcut is registered.
    - _Requirements: 1.4, 4.4, 9.3_
  - [x] 6.4 Build the history view: newest-first list, final and raw text, mode, cleanup status, warning, copy final, copy raw, delete, clear-all confirmation, and rerun-cleanup mode control. — Status: completed
    - Show a clear error if a rerun fails and keep the previous final text visible.
    - _Requirements: 3.8, 6.3, 6.4, 6.7_
  - [x] 6.5 Build Setup and Settings views: provider key status and entry, model fields, language, default mode, input mode and shortcut, automatic paste, start on login, dictionary terms, replacement rules, storage-mode warning, and first-run guidance. — Status: completed
    - Groq is shown as required. DeepSeek is shown as optional with raw fallback explained.
    - Validate before calling the bridge and show returned main-process errors next to the field.
    - _Requirements: 5.1, 5.3, 5.5, 7.1, 7.2, 7.3, 7.4, 9.1, 9.2_
  - [x] 6.6 Add renderer tests with a fake `window.flowApi` for overlay states, setup guidance, missing-key handling, settings validation, dictionary and rule editing, history actions, and clear-all confirmation. — Status: completed
    - _Requirements: 6.3, 6.4, 7.1, 7.4, 9.1, 9.2_

- [x] 7. Packaging, verification, and guide — Status: completed
  - [x] 7.1 Configure the production build and electron-builder Linux x64 AppImage with app ID, product name, icons, and file list. Build the AppImage and confirm it starts and shows tray and dashboard. Recorded limit: direct AppImage run on this machine needs `libfuse.so.2`; startup was checked with `--appimage-extract-and-run` and the extracted binary; tray and dashboard were not visually reviewed. — Status: completed
    - _Requirements: 9.3_
  - [x] 7.2 Add an automated smoke test that runs the controller pipeline with fake providers and real temp-directory stores, then verifies the history entry, clipboard text, and temp-file deletion. — Status: completed
    - _Requirements: 2.5, 4.1, 6.1, 6.5_
  - [x] 7.3 Run typecheck, the test suite, production build, and manual Linux checks from design Section 11. Fix failures and record what could not be checked, especially live provider calls and Wayland behavior. — Status: completed
    - _Requirements: 1.1, 1.2, 1.4, 4.2, 4.4, 8.6, 9.3_
  - [x] 7.4 Write the README with setup, API key entry, usage, default shortcut, data locations, autostart, Wayland paste fallback, troubleshooting, and test commands. Update the progress table and final results in this file. — Status: completed
    - _Requirements: 9.4_


- [x] 11. UI cleanup (unslop), small widget windows, and stronger cleanup (2026-12-19) — Status: completed
  - [x] 11.1 Apply the unslop direction to the dashboard and overlay: graphite surfaces, one amber accent, no gradients, glows, colored shadows, pulsing, uppercase tracked labels, or pill badges; add the amber meter bars and keycap chip as the signature detail. Rewrite `src/renderer/styles.css` and `src/renderer/overlay.css`. — Status: completed
    - Verified: `npm run typecheck`, `npx vitest run` (27 files, 234 tests), `npm run build`, `npm run dist`, `npm run install-launcher`; the installed app restarted and logged `app_started`, `paste_backend` ydotool, and `shortcut_registration` registered. Visual review of the live windows was not done because the assistant could not capture the desktop display.
  - [x] 11.2 Make the windows small widgets: dashboard 480×680 (min 400×520, one column), overlay 360×64 active, 360×96 copied hint, 360×120 clipboard failure, 340×64 notice, 400×132 pending failure; update `src/main/windows.ts` and `src/main/overlay-visibility.ts`. — Status: completed
    - Verified: `tests/overlay-visibility.test.ts` compact-size checks.
  - [x] 11.3 Strengthen cleanup: remove fillers, stutters, and repeated phrases; apply spoken edit commands (scratch/delete that, start over, new paragraph/line, punctuation names, quotes, all caps, style commands) without typing them; keep the data/instruction boundary. Update `src/shared/cleanup.ts`, tests, README, and design Section 16.6–16.7. — Status: completed
    - Verified: `tests/cleanup.test.ts`; no live DeepSeek calls.
  - [x] 11.4 Capture cleanup edge cases and gotchas in `CORE_CLEANUP_RULES`: command word vs normal content, negated and repeated commands, command order, style conflicts, `all caps` target, more punctuation commands, line break and paragraph rules, never return empty text, filler-looking content words, intentional repetition, self-correction phrases vs unsure guesses, protected names/links/code/numbers, mixed language and non-English commands, fake-instruction data, no replies or added notes, JSON escaping. Update tests, README, and design Section 16.7. — Status: completed
    - Verified: `npm run typecheck`, `npx vitest run` (27 files, 235 tests), `npm run build`, `npm run dist`, `npm run install-launcher`, and installed app restart (`app_started`, `paste_backend` ydotool, `shortcut_registration` registered). Live DeepSeek output with the new prompt rules not checked.


## Final Results

- All 33 original subtasks are complete. `npm run typecheck` passed. `npm test` passed with 25 test files and 206 tests at version 1 verification; after the follow-up work in groups 8–11 it passes with 27 files and 235 tests. Automated tests use fakes, mocks, and temp directories only; no live Groq or DeepSeek calls are made by the test suite.
- `npm run build` passed. `npm run dist` (electron-builder 26.18.0) built `release/VoxPaste-0.1.0-x86_64.AppImage` with the 512x512 icon, file list, desktop file `vox-paste.desktop`, `StartupWMClass=vox-paste`, and `--no-sandbox` in the AppImage entry.
- Packaged startup was checked through extraction because this machine lacks `libfuse.so.2` for direct AppImage mounting. With `--appimage-extract-and-run` and with the extracted binary, the app logged `app_started` and `shortcut_registration` outcome `unavailable`; no `tray_failed` or `window_load_failed` event appeared. Remote debugging listed both renderer pages: `out/renderer/index.html` (VoxPaste) and `out/renderer/overlay.html` (Dictation overlay).
- Shutdown check: the first SIGTERM check exposed a quit hang because `app.quit()` was called inside the canceled before-quit tick. `AppShell` now defers the second quit with `setImmediate`; recheck with the built binary logged `app_quit`, exited with code 0, and left no process behind.
- Features delivered: settings, secrets, history, autostart, recording temp store, Groq and DeepSeek clients, cleanup prompts/guard, replacement engine, cleanup service, dictation controller with pending Retry/Discard and reclean, IPC router with sender and payload checks, preload API (16 fixed methods), non-focusable overlay with capture/meter/timer/errors, dashboard Setup/Dictation/History/Settings views, tray menu with state-aware Start/Stop and recovery actions, icon, AppImage packaging, README, and spec verification records. Follow-up features include six cleanup modes (including Numbered), automatic numbered-list formatting, clickable launcher, automatic paste fixes, X11/XWayland backend, renderer state sync, recorder completion watchdog, live preview removal, and a duplicate-toggle guard for the desktop shortcut.
- Manual limits still open: hold-to-talk (no release-capable backend on this desktop); `wtype` and `xdotool` fallback paste branches (not exercised because `ydotool` succeeds); visual review of every dashboard view; and Windows/macOS builds. Verified live on this machine after the follow-up fixes: real shortcut start/stop, multiple consecutive dictations, live Groq transcription, DeepSeek cleanup, and automatic paste into a focused field (logs show `groq_success`, `deepseek_success`, `insertion_result` outcome `pasted`).
- Local workarounds: dev and packaged app run with `--no-sandbox` because `chrome-sandbox` is not set up here. Direct AppImage launch needs FUSE 2 (`libfuse.so.2`) or `--appimage-extract-and-run`.

## Completion Log

- **2026-12-19, task group 11.4:** Added edge cases and gotchas to `CORE_CLEANUP_RULES` in `src/shared/cleanup.ts`: command words kept as content or inside quotes, negated commands ignored, repeated commands run once, spoken order, style command overrides mode, `all caps` target, added punctuation commands, line break and paragraph rules, never an empty result, filler-looking content words and intentional repetition, self-correction phrases vs unsure guesses, protected names/dictionary/links/code/numbers, mixed language and non-English commands, fake-instruction text as data, no replies or notes, JSON escaping. Added the edge-case assertions to `tests/cleanup.test.ts` and updated `README.md` and design Section 16.7. `npm run typecheck`, `npx vitest run` (27 files, 235 tests), `npm run build`, `npm run dist`, and `npm run install-launcher` passed; the installed app restarted and logged `app_started`, `paste_backend` ydotool, and `shortcut_registration` registered. Not verified: live DeepSeek output with the new rules.

- **2026-12-19, task group 11:** Applied the unslop direction (graphite panel, warm amber signal, meter bars and keycaps as signature) to `src/renderer/styles.css` and `src/renderer/overlay.css`; removed gradients, glows, pulsing, colored shadows, uppercase tracked labels, and pill badges. Made the dashboard a 480×680 widget window and shrank overlay sizes to 340–400 wide and 64–132 tall. Strengthened the DeepSeek cleanup prompt with more filler/stutter removal, one clean copy of repeated phrases, and spoken edit commands (scratch/delete that, start over, new paragraph/line, punctuation names, quotes, all caps, style commands) while keeping the transcript as data. Not verified: live visual review and live DeepSeek output quality.

- **2026-12-19, task group 10:** Fixed shortcut presses on Pantheon that started and stopped dictation at once. `dconf` had both `vox-paste` and an old `wispr-flow-alternative` custom shortcut entry for `<Control><Shift>space`; the active list held only `vox-paste`, but journal logs showed `gsd-media-keys` and gala each launched the app for one key press, so two copies sent `--toggle` 6 ms apart and the overlay showed "No audio was captured". Added `ToggleDedupe` (`src/main/input/toggle-dedupe.ts`, 500 ms window) and used it in `AppShell.handleExternalToggle`; dropped copies log `shortcut_triggered` outcome `duplicate_ignored`. Added `tests/toggle-dedupe.test.ts`. Ran `npm run typecheck`, the full test suite, `npm run build`, `npm run dist`, and `npm run install-launcher`; restarted the installed app. Real key press and live audio capture after the fix need a user check.
- **2026-12-18, task group 7:** Subtasks 7.1–7.4 completed. Configured electron-builder 26.18.0 in `package.json` with appId, product name, 512x512 icon, file list, desktop name sync, Linux x64 AppImage target, and embedded `--no-sandbox`. Built `release/VoxPaste-0.1.0-x86_64.AppImage`. Direct AppImage run fails on this machine because `libfuse.so.2` is missing; with `--appimage-extract-and-run` and with the extracted binary the app started, logged `app_started` and `shortcut_registration` unavailable, had no load/tray failure logs, and remote debugging showed both renderer pages loaded. Fixed a quit hang found by SIGTERM testing: defer the second `app.quit()` with `setImmediate` so it runs after the canceled before-quit tick; recheck logged `app_quit`, exited 0, and left no process. Added `tests/smoke-pipeline.test.ts` (real SettingsStore, SecretStore, HistoryStore, RecordingStore, CleanupService, TextInserter; fake Groq/DeepSeek) verifying history entry, clipboard text, replacement, and temp-file deletion. Wrote `README.md`. Ran `npm run typecheck`, the full test suite, `npm run build`, and `npm run dist`. Not verified manually: live provider calls, real shortcut/hold/auto-paste, and visual review of the windows. Updated design Sections 6–9, 11, 13, 15 and this file.
- **2026-12-18, task group 6:** Subtasks 6.1–6.6 completed. Built the dashboard shell with Setup, Dictation, History, and Settings views; added accessible labels, loading/empty/error states, memory-only key warning, recovery notices, key entry/clear, settings validation and field-mapped main errors, dictionary and replacement editing, history newest-first list with copy/raw toggle/delete/reclean/clear confirmation, and tray navigation. Built the overlay with non-focusable capture, meter, timer, busy/result/error states, Retry, Discard, Stop, Start, Copy fallback, and the copied hint. Rewrote `AppShell` to wire stores, controller, input service, text inserter, tray, windows, IPC, overlay visibility, settings side effects with rollback, startup reconciliation/notices, overlay crash recovery, and graceful shutdown. Added tray icon `build/icon.png`. Wrote IPC router tests (16) and renderer tests (23 across overlay, dashboard flows, and settings) with jsdom/Testing Library and a fake `window.flowApi`. All tests passed.
- **2026-12-18, task group 5:** Subtasks 5.1–5.5 completed. Added `RecordingStore`, `overlay-visibility`, and the full `DictationController` state machine and pipeline with pending Retry/Discard, reclean, stale-result guards, limits, overlay failure cancellation, and quit cleanup. Unit and integration tests covered recording store, overlay sizing/hide delays (copied hint 4,000 ms), and controller flows (25 controller tests); all passed. `npm run typecheck` passed.
- **2026-12-18, task group 4:** Subtasks 4.1–4.5 completed. Verified current provider docs (Groq `whisper-large-v3-turbo` and transcription endpoint; DeepSeek `deepseek-flash`, `thinking: { type: 'disabled' }`, JSON output, legacy `deepseek-chat` discontinued). Implemented `GroqClient`, `DeepSeekClient` with one retry for network/5xx only, cleanup prompts and output guard, Unicode whole-word case-insensitive `ReplacementEngine`, and `CleanupService` with fallback paths. Mocked-fetch and unit tests passed for all four modules.
- **2026-12-18, task group 3:** Subtasks 3.1–3.5 completed. Implemented `JsonFileStore` with serialized atomic writes and corrupt-file backup recovery, `SecretStore` with encrypted vs memory-only mode (Linux `basic_text` treated as not encrypted; no `secrets.json` in memory-only mode), `SettingsStore` with validation, side effects, rollback, and persistence, `LinuxAutostart` with quoting and atomic apply, and `HistoryStore` with newest-100 cap and newest-first list. All targeted store/autostart tests passed.
- **2026-12-17, task group 2:** Subtasks 2.1–2.4 completed. Probe results are in design Section 7.3: microphone capture works (`audio/webm;codecs=opus`, 10,016 bytes in 1,201 ms), clipboard write/read and restore work, no paste helpers are installed, no hold-to-talk backend exists, and the GlobalShortcuts portal frontend is absent (xdg-desktop-portal 1.18.4). Electron 45 returned `true` from `globalShortcut.register()` anyway. A 20 s wait run recorded no activation callback, but automation could not inject a real key press, so real shortcut activation remains unverified. `InputService` now runs a portal preflight and treats the missing portal as unavailable. Checks: `npm run typecheck` passed; `npm test` passed with 8 files and 62 tests; `npm run build` passed; the built probe ran with `npx electron --no-sandbox out/main/probe.js` and exited 0 with no app errors.
- **2026-12-17, task group 1:** Subtasks 1.1–1.4 completed. `npm run typecheck` passed. `npm test` passed: 4 files, 28 tests. `npm run build` passed. The dev server started and the dashboard preview rendered with no console errors. The Electron dev app started and wrote its log under `~/.config/vox-paste/logs/` only with `--noSandbox`; without that flag, Chromium stopped on the local `chrome-sandbox` helper setup. That is a dev workaround, not a production fix. The packaged-app sandbox decision stays open for tasks 7.1 and 7.3. Wayland shortcuts, hold-to-talk, and paste are still unverified until task 2.1.

- [x] 8. Follow-up features (2026-12-18, user request: formatting, real-time formatting, clickable launcher, automatic paste) — Status: completed
  - [x] 8.1 Formatting: add an explicit sentence/paragraph formatting rule and mode wording to the cleanup prompt; add a Formatting style selector on the Dictation tab that saves `defaultCleanupMode`. — Status: completed
    - Verified: `tests/cleanup.test.ts`, `tests/dictation-controller.test.ts`, renderer tests, `npm run typecheck`, `npm test` (26 files, 226 tests). Live DeepSeek output with the new prompt not checked.
  - [x] 8.2 Real-time formatting preview: add `livePreview` setting (default true), timesliced MediaRecorder chunks, `flow:live-preview` overlay-only IPC with validation, `DictationController.livePreview`, overlay preview line, taller overlay, Settings checkbox, and older-settings merge in `SettingsStore.load`. — Status: removed (superseded by 9.5).
    - Verified: unit/controller/renderer/overlay-visibility tests and settings upgrade test pass. Live preview with real Groq/DeepSeek calls and visual check of the overlay not verified.
  - [x] 8.3 Clickable launcher: add `scripts/install-linux-launcher.mjs` (`npm run install-launcher`) that installs the AppImage copy and icon under `~/.local/share/vox-paste/` and writes Desktop and application menu `.desktop` entries; install `libfuse2t64` so the AppImage starts directly. — Status: completed
    - Verified: script ran; `~/Desktop/VoxPaste.desktop` and `~/.local/share/applications/vox-paste.desktop` exist with the expected Exec/Icon. The app started from the installed AppImage (`app_started` in the log). Double-clicking the Desktop icon was not tested (no visual check).
  - [x] 8.4 Automatic paste: install `ydotool`, `wtype`, `xdotool`; add `/etc/udev/rules.d/60-vox-paste-uinput.rules` for `/dev/uinput` user access; reorder Linux adapters to `ydotool`, `wtype`, `xdotool`; require `/dev/uinput` access (or `YDOTOOL_SOCKET`) for the ydotool probe; try other helpers after a paste failure; log `paste_backend`. — Status: completed
    - Verified: `ydotool key 29:1 47:1 47:0 29:0` exits 0, `/dev/uinput` is user-writable, and the app logged `paste_backend` outcome `ydotool` on startup. `wtype` reports the compositor has no virtual keyboard protocol. Pasting into a focused app through real dictation is not yet verified by the assistant.
  - [x] 8.5 Update README and design.md (Section 16) with the new features, setup steps, and verification results. — Status: completed

- [x] 9. Stability, paste, formatting, and cleanup follow-ups (2026-12-18) — Status: completed
  - [x] 9.1 Add renderer state sync (`flow:sync-dictation-state`) after subscribing in the overlay and dashboard, and a 15 s recorder completion watchdog in the controller so a missed overlay state cannot wedge the app in `transcribing`. — Status: completed
    - Verified: `tests/ipc.test.ts`, `tests/renderer/overlay.test.tsx`, `tests/dictation-controller.test.ts`; reproduced the original wedge from `app.log` and confirmed recovery.
  - [x] 9.2 Fix automatic paste: use `ydotool key ctrl+v` with legacy numeric-keycode fallback; write the clipboard before hiding the overlay; add a 150 ms settle delay; keep the overlay hidden after a successful paste and use the `beforePaste` hook to hide it before Ctrl+V. — Status: completed
    - Verified: `tests/paste-adapters.test.ts`, `tests/text-inserter.test.ts`, `tests/overlay-visibility.test.ts`, live focused-field paste tests.
  - [x] 9.3 Force Electron's X11/XWayland backend (`--ozone-platform=x11`) in the AppImage config, launchers, autostart args, and desktop shortcut command so the clipboard syncs to Wayland apps and `focusable:false` works. — Status: completed
    - Verified: process args, gsettings shortcut command, launcher Exec, GTK focus probe, live paste into focused field.
  - [x] 9.4 Add numbered-list formatting: a `numbered` cleanup mode (`1. `, `2. `, `3. `) and an automatic spoken-enumeration numbered-list rule in the shared cleanup prompt; update validation, UI, README, and tests. — Status: completed
    - Verified: `tests/cleanup.test.ts`, `tests/validation.test.ts`, renderer tests.
  - [x] 9.5 Remove live preview/transcription: delete `livePreview` setting and UI, `flow:live-preview` IPC and validation, `DictationController.livePreview`, overlay preview UI and CSS, 1 s timeslice, and `live_preview` log event; ignore legacy `livePreview` keys on settings load. — Status: completed
    - Verified: `tests/validation.test.ts`, `tests/settings-store.test.ts`, `tests/preload-api.test.ts`, overlay/controller tests.
  - [x] 9.6 Rebuild/reinstall the AppImage, restart the app, verify startup logs, update README/design/requirements/tasks, and record manual verification results. — Status: completed
    - Verified: `npm run typecheck`, `npm test` (26 files, 229 tests), `npm run dist`, `npm run install-launcher`; live shortcut, Groq, DeepSeek, and paste checks passed on this machine.

- [x] 10. Duplicate shortcut toggle fix (2026-12-19) — Status: completed
  - [x] 10.1 Deduplicate external toggle requests in `AppShell` with `ToggleDedupe` (500 ms window) and log `shortcut_triggered` outcome `duplicate_ignored` for dropped copies. — Status: completed
    - Cause: on Pantheon both gala and gsd-media-keys run the same custom shortcut command, so one key press launches two app copies and each copy sends `--toggle` within 6 ms. Recording started and stopped at once, which showed "No audio was captured".
    - Verified: `tests/toggle-dedupe.test.ts` (4 tests); `app.log` from 2026-12-19 shows pairs of `shortcut_triggered` 6 ms apart; journal shows one launch by gsd-media-keys and one by gala. Real key press after this fix was not injected by the assistant.
  - [x] 10.2 Rebuild the AppImage, refresh the installed launcher, restart the app, and update README/design/tasks. — Status: completed

- [x] 11. Audit fixes and cleaner cleanup output (2026-12-23) — Status: completed
  - [x] 11.1 Audit the full main flow (controller, overlay, app shell, IPC, storage, validation, insertion) for edge cases. Fixed: double Retry pipeline race, late recorder failure cancelling an accepted session, shortcut toggle dropped or run too early during startup, blank dashboard after a renderer crash, bare single-key shortcuts accepted, same-second corrupt backups overwritten on Linux. — Status: completed
    - Verified: `tests/dictation-controller.test.ts`, `tests/validation.test.ts`, `tests/json-file-store.test.ts`.
  - [x] 11.2 Strengthen the cleanup prompt for filler openers and spoken padding after live history showed `All right, so ... Yeah.` left in cleaned text; update README, DOCUMENTATION.md, and prompt tests. — Status: completed
    - Verified: `tests/cleanup.test.ts`; live DeepSeek output with the new prompt was not checked.
  - [x] 11.3 Typecheck, tests (27 files, 238 tests), rebuild AppImage, refresh launcher, and restart the installed app. — Status: completed

- [x] 12. OpenRouter support, model list with per-model switches, and GitHub release (2026-12-30) — Status: completed
  - [x] 12.1 Add OpenRouter as a secret provider and as a transcription and cleanup provider. New `OpenRouterClient` handles `/api/v1/audio/transcriptions` and `/api/v1/chat/completions`; controller and `CleanupService` switch provider by settings; error codes use the `OPENROUTER_` prefix. — Status: completed
    - Verified: `tests/openrouter-client.test.ts`, `tests/cleanup.test.ts`, `tests/dictation-controller.test.ts`, `tests/secret-store.test.ts`. Live OpenRouter calls were not made.
  - [x] 12.2 Add pulled model list with per-model on/off switches. Settings stores `models` entries with provider, task, model, and `enabled`. New `listProviderModels` fetches Groq, DeepSeek, and OpenRouter model lists; new `flow:list-models` IPC channel and preload `listModels`. Settings UI adds provider selects, model selects limited to switched-on models, pull buttons, filter, and checkboxes. — Status: completed
    - Verified: `tests/model-catalog.test.ts`, `tests/ipc.test.ts`, `tests/preload-api.test.ts`, `tests/validation.test.ts`, `tests/renderer/dashboard-settings.test.tsx`.
  - [x] 12.3 Bump version to 0.2.0, update README, DOCUMENTATION.md, design, and add `AGENT_INSTALL.md`. Extend the launcher script with `--appimage <path>`. Publish the repository and release `v0.2.0` with the AppImage and SHA-256 checksum on GitHub. — Status: completed
    - Verified: typecheck, 29 test files / 262 tests, build pass; AppImage built and release assets uploaded.
