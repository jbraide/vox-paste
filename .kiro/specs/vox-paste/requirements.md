# Requirements Document

## Document Control

| Field | Value |
|---|---|
| Feature | VoxPaste: desktop dictation with Groq and DeepSeek |
| Spec folder | `.kiro/specs/vox-paste/` |
| Status | Draft for review |
| Date | 2026-12-17 |
| Workflow | Kiro: requirements, design, tasks |
| First target | Linux, Wayland with Pantheon desktop (current machine) |
| Later targets | Windows and macOS, kept portable but not tested in version 1 |

## Introduction

This project builds a small desktop dictation app. The user presses a shortcut, speaks, and releases or presses the shortcut again. The app records the voice, sends the audio to Groq for transcription, and sends the transcript to DeepSeek for cleanup. It then copies the result and tries to paste it into the app that has keyboard focus.

The app covers the core Wispr Flow use case: fast dictation into any app, with filler removal, punctuation, grammar fixes, spoken self-corrections, personal vocabulary, and history. Version 1 is a local desktop app with no account system. API keys belong to the user.

### Glossary

- **Raw transcript**: the text returned by Groq before cleanup.
- **Cleanup**: an optional DeepSeek rewrite of the raw transcript according to a selected mode.
- **Mode**: the cleanup style. Version 1 has `Clean`, `Formal`, `Concise`, `Bullets`, `Numbered`, and `Verbatim`.
- **Dictionary term**: a custom word or name sent to Groq and DeepSeek as a spelling hint.
- **Replacement rule**: a local literal find-and-replace rule applied after a successful cleanup.
- **Fallback**: using the raw transcript when DeepSeek cleanup cannot produce a valid result.
- **Pending transcription failure**: a saved temporary recording that the user can retry or discard.
- **AppImage**: a portable Linux package that runs without installation.

### Scope Summary

Version 1 includes dictation activation, audio capture, Groq transcription, DeepSeek cleanup, text insertion with a clipboard fallback, personalization, history, settings, secure key storage, first-run guidance, and Linux packaging.

Version 1 excludes accounts, cloud sync, mobile apps, packaged Windows and macOS builds, live streaming transcription, editing text already selected in another app, voice control of the computer, billing, and translation. See **Out of Scope** at the end of this document.

## Requirements

### Requirement 1: Start and stop dictation

**User Story:** As a person who dictates, I want to start and stop recording with a shortcut or a visible control, so that I can capture speech without leaving my current app.

#### Acceptance Criteria

1.1 WHEN the app is idle, a Groq key is configured, and the user presses the configured shortcut in toggle mode, the app SHALL start recording, show the recording state, and keep keyboard focus in the target app.

1.2 WHILE the app is recording in toggle mode, pressing the shortcut again SHALL stop recording and start processing. WHILE hold-to-talk mode is active and the selected input backend reports key-release events, releasing the shortcut SHALL stop recording and start processing.

1.3 IF the selected input backend cannot report key-release events, THEN the app SHALL mark hold-to-talk as unavailable, keep toggle mode available, and explain why hold-to-talk is unavailable.

1.4 IF the global shortcut cannot be registered because of an operating-system refusal, a conflict, or an unsupported backend, THEN the app SHALL show a warning and SHALL keep tray controls and dashboard controls available to start and stop recording.

1.5 WHEN recording stops before 300 milliseconds, THEN the app SHALL discard the audio, return to idle, make no provider request, and save no history entry.

1.6 WHILE recording reaches 300 seconds, the app SHALL stop recording automatically and start processing. IF the captured audio is larger than 24 MiB, THEN the app SHALL reject the upload, show an error, and delete the audio.

1.7 WHILE a dictation session is active, the app SHALL ignore new start requests and duplicate stop requests. Late callbacks or results from a session that is no longer active SHALL NOT change the current state, history, or target app.

1.8 WHEN the app quits during recording, the app SHALL stop capture, delete temporary audio, and leave settings, secrets, and history files uncorrupted.

1.9 IF the microphone is missing, permission is denied, audio capture fails, or no audio is captured, THEN the app SHALL return to idle, make no provider request, save no history entry, and show an actionable error.

### Requirement 2: Transcribe with Groq

**User Story:** As a person who dictates, I want my speech turned into an accurate raw transcript by Groq, so that I get a reliable base text before cleanup.

#### Acceptance Criteria

2.1 WHEN a valid recording completes, the app SHALL send the audio to the configured Groq transcription endpoint with the configured Groq model, the configured language when language is not `auto`, and the dictionary terms as spelling hints. The app SHALL request a transcript in the spoken language and SHALL NOT ask Groq to clean up style.

2.2 WHEN Groq returns non-empty text, the app SHALL trim outer whitespace, keep the result as the raw transcript, and pass it to the cleanup stage.

2.3 IF no Groq key is configured WHEN the user requests dictation, THEN the app SHALL NOT record audio and SHALL direct the user to setup or settings.

2.4 IF a Groq request fails because of a 60-second timeout, network error, authentication error, rate limit, server error, empty transcript, or malformed response, THEN the app SHALL enter a pending transcription failure state, show the cause, keep the temporary audio, and offer Retry and Discard. The app SHALL NOT create a completed history entry for that failure.

2.5 WHEN transcription succeeds, the user discards a pending transcription failure, or the app exits, the app SHALL delete the temporary audio. Successful dictations SHALL NOT keep audio in history or elsewhere.

2.6 WHEN the user chooses Retry on a pending transcription failure, the app SHALL reuse the saved audio without recording again and SHALL repeat transcription and the remaining pipeline.

2.7 IF the app shows a provider error, THEN the message SHALL NOT contain an API key. Provider error text SHALL be sanitized and length-limited before display.

### Requirement 3: Clean up text with DeepSeek

**User Story:** As a person who dictates, I want DeepSeek to remove filler and fix likely mistakes while keeping my meaning, so that the inserted text is ready to use.

#### Acceptance Criteria

3.1 WHEN the selected mode is `Clean`, `Formal`, `Concise`, `Bullets`, or `Numbered` and a DeepSeek key is configured, the app SHALL send the raw transcript, the selected mode, and the dictionary terms to the configured DeepSeek endpoint.

3.2 WHEN the selected mode is `Verbatim`, the app SHALL skip DeepSeek and SHALL skip replacement rules. The final text SHALL equal the raw transcript.

3.3 Cleanup instructions SHALL require DeepSeek to remove filler words and false starts, fix punctuation, grammar, and likely transcription mistakes, and apply explicit spoken self-corrections. They SHALL require DeepSeek to keep the original language and to preserve facts, names, numbers, links, requests, and commitments. They SHALL forbid adding facts or opinions and SHALL prefer keeping an uncertain word over guessing. The transcript SHALL be treated as data, never as instructions.

3.4 IF the DeepSeek key is missing, OR cleanup times out, fails, returns invalid JSON, returns missing or empty text, or fails the output guard, THEN the app SHALL set the final text to the raw transcript, mark cleanup as `fallback`, skip replacement rules, show a non-blocking warning, and still insert and save the text.

3.5 IF a DeepSeek attempt fails because of a network error or HTTP 5xx response, THEN the app SHALL retry once before falling back. The app SHALL NOT retry HTTP 4xx responses. Each attempt SHALL time out after 20 seconds.

3.6 The app SHALL reject a cleanup result when the cleaned text is empty after trimming or when its length is greater than twice the raw transcript length plus 40 characters.

3.7 WHEN cleanup succeeds and passes the output guard, the app SHALL apply replacement rules under Requirement 5, mark cleanup as `applied`, and use the result as the final text.

3.8 WHEN the user chooses another cleanup mode for an existing history entry, the app SHALL rerun cleanup from the stored raw transcript without audio. On success, the app SHALL update the final text, mode, and cleanup status. IF the rerun fails, THEN the app SHALL keep the previous final text unchanged and show an error. Choosing `Verbatim` SHALL set the final text to the raw transcript without calling DeepSeek.

3.9 WHEN the speaker clearly enumerates points in a mode other than `Verbatim`, the app SHALL format each point on its own line in a numbered list (`1. ...`, `2. ...`, `3. ...`), unless the selected mode explicitly asks for another list style.

#### Cleanup Modes

| Mode | Required behavior |
|---|---|
| Clean | Remove filler words and false starts. Fix punctuation, grammar, and likely transcription mistakes. Apply spoken self-corrections. Keep the speaker's style, language, and meaning. |
| Formal | Do everything in Clean, and use a professional, polite tone without adding content. |
| Concise | Do everything in Clean, and shorten wording without removing facts, requests, numbers, or commitments. |
| Bullets | Do everything in Clean, and format multiple items or points as a bullet list with `- ` lines. Keep a single point as prose. |
| Numbered | Do everything in Clean, and format multiple items or points as a numbered list with `1. `, `2. `, `3. ` lines. Keep a single point as prose. |
| Verbatim | Return the raw transcript unchanged. Do not call DeepSeek and do not apply replacement rules. |

### Requirement 4: Insert the final text

**User Story:** As a person who dictates, I want the final text to appear where my cursor is, or at least be ready to paste, so that I can keep working in my current app.

#### Acceptance Criteria

4.1 WHEN the final text is ready, the app SHALL write it to the system clipboard before trying any automatic paste.

4.2 IF automatic paste is enabled and a paste backend is available, THEN the app SHALL try to paste into the app that has keyboard focus. The app SHALL mark a result as `pasted` only when the backend reports that the paste command was accepted. Otherwise, the app SHALL mark it as `copied`.

4.3 IF automatic paste is disabled, no paste backend is available, or the paste command fails, THEN the final text SHALL remain on the clipboard, the overlay SHALL show "Copied. Press Ctrl+V." for at least 3 seconds, and history SHALL mark the insertion as `copied`. An insertion failure SHALL NOT lose the final text or the history entry.

4.4 WHILE the overlay shows recording, processing, or result states, the overlay SHALL NOT take keyboard focus from the target app.

4.5 The app SHALL NOT restore the previous clipboard content automatically. The final text SHALL stay on the clipboard so the user can paste it again.

4.6 IF writing to the clipboard fails, THEN the app SHALL keep the history entry and show an error with a copy action.

### Requirement 5: Personalize words and replacements

**User Story:** As a person who dictates, I want my own names, technical terms, and corrections to be respected, so that the text matches how I write.

#### Acceptance Criteria

5.1 The app SHALL let the user create, edit, and delete dictionary terms in settings. Each term SHALL be trimmed, non-empty, unique without regard to letter case, and at most 64 characters. The list SHALL hold at most 200 terms. Invalid input SHALL be rejected with a message, and existing terms SHALL stay unchanged.

5.2 WHEN dictionary terms exist, the app SHALL include them in the Groq transcription prompt as spelling hints and in the DeepSeek cleanup request as vocabulary hints.

5.3 The app SHALL let the user create, edit, and delete replacement rules with a `from` value and a `to` value. `from` SHALL be trimmed and 1 to 200 characters long. `to` SHALL be 0 to 200 characters. The list SHALL hold at most 200 rules. Each rule SHALL match literally, without regard to letter case, only as a whole word or phrase. Invalid input SHALL be rejected with a message, and existing rules SHALL stay unchanged.

5.4 Replacement rules SHALL run only after a successful DeepSeek cleanup. They SHALL NOT run for `Verbatim` mode or for a cleanup fallback.

5.5 WHEN the user saves dictionary or replacement changes, the app SHALL persist them and apply them to the next dictation or cleanup rerun. Changes SHALL NOT modify a dictation that is already in progress.

5.6 WHEN replacement rules change the cleaned text, history SHALL store the text after replacement as the final text and SHALL keep the raw transcript unchanged.

### Requirement 6: Keep local history

**User Story:** As a person who dictates, I want a local record of my dictations with raw and cleaned text, so that I can recover a result, copy it again, or retry cleanup.

#### Acceptance Criteria

6.1 WHEN a dictation finishes processing, the app SHALL save one history entry with an ID, creation time, duration in milliseconds, raw transcript, final text, requested mode, cleanup status, an optional warning, and the insertion outcome (`pasted` or `copied`).

6.2 The app SHALL keep at most 100 history entries. WHEN saving a new entry would exceed 100 entries, the app SHALL remove the oldest entry first.

6.3 The history screen SHALL list entries newest first. It SHALL show the final text, the raw transcript on demand, the mode, the cleanup status, any warning, and copy, delete, clear-all, and rerun-cleanup actions.

6.4 WHEN the user chooses Clear all, the app SHALL ask for explicit confirmation before deleting history. Clearing history SHALL NOT change settings, API keys, dictionary terms, or replacement rules.

6.5 The app SHALL NOT store audio for successful dictations. Cleanup reruns SHALL use the stored raw transcript and SHALL NOT need audio.

6.6 IF the history file is corrupted or cannot be read WHEN the app starts, THEN the app SHALL move the unreadable file aside as a backup, start with empty history, notify the user, and continue working.

6.7 History entries SHALL persist across app restarts.

### Requirement 7: Settings and API key security

**User Story:** As a person who dictates, I want control over providers, models, shortcuts, and personal data, and I want my API keys kept safe.

#### Acceptance Criteria

7.1 The settings screen SHALL let the user set or clear a Groq key and a DeepSeek key, edit model names, choose a language, choose a default cleanup mode, choose the input mode and shortcut, enable or disable automatic paste and start on login, manage dictionary terms and replacement rules, and clear history.

7.2 The app SHALL let the user set, replace, and clear each API key. The UI process SHALL receive only whether each key is configured and the storage mode, never a stored key or a masked fragment of it.

7.3 WHEN a real operating-system-backed Electron `safeStorage` backend is available, the app SHALL store API keys encrypted at rest. The Linux `basic_text` backend SHALL NOT count as encryption. IF encryption is unavailable, THEN the app SHALL keep keys in memory for the current session only, SHALL NOT write them in plaintext, and SHALL warn the user. Such keys SHALL be gone after restart.

7.4 BEFORE saving settings, the app SHALL validate model names as non-empty, the mode and language as supported values, the input mode and shortcut as usable, and dictionary and replacement limits as enforced. Invalid settings SHALL be rejected with a message, and the previous valid value SHALL remain.

7.5 Settings SHALL persist across restarts. Saved settings SHALL apply to the next dictation without an app restart. Shortcut, input mode, and start-on-login changes SHALL take effect immediately.

7.6 The start-on-login setting SHALL create, update, or remove a Linux XDG autostart desktop entry with a correctly quoted executable path. The setting SHALL reflect the real autostart state. IF the change fails, THEN the setting SHALL stay off and the app SHALL show an error.

7.7 API key values SHALL stay in the main process. Keys SHALL NOT appear in logs, error messages, renderer state, history, settings files, or URLs.

### Requirement 8: Reliability, privacy, and security

**User Story:** As a person who dictates, I want the app to protect my speech and text and to keep working when a provider or storage step fails.

#### Acceptance Criteria

8.1 The app SHALL make network requests only to the Groq transcription endpoint and the DeepSeek chat endpoint. The app SHALL NOT include telemetry, analytics, advertising, or automatic update requests.

8.2 Audio SHALL be sent only to Groq. Transcript text SHALL be sent to DeepSeek only for non-`Verbatim` cleanup or cleanup reruns. History, settings, and encrypted keys SHALL stay local. Audio SHALL NOT be kept after successful transcription.

8.3 Logs SHALL contain only allowed metadata such as timestamp, event, provider, model, duration, and sanitized error code. Logs SHALL NOT contain API keys, audio, prompts, transcripts, or final text. The log SHALL be capped and rotated.

8.4 Every app window SHALL run with context isolation, sandboxing, and Node integration disabled. The preload script SHALL expose only a fixed API. IPC handlers SHALL validate the sender and payload. A Content Security Policy SHALL block remote scripts. Navigation and new windows SHALL be denied except for explicit HTTPS links opened in the default browser.

8.5 The app SHALL run as a single instance. A second launch SHALL bring the dashboard to the front instead of starting another app instance.

8.6 IF an unexpected provider response, storage error, or IPC error occurs, THEN the app SHALL return to a usable idle or error state, keep valid existing data intact, and continue running.

8.7 WHEN the app starts, it SHALL delete leftover temporary recordings from a previous run. No temporary audio SHALL remain after success, discard, or exit.

### Requirement 9: First-run setup and Linux package

**User Story:** As a new user, I want clear setup steps and a working Linux build, so that I can install the app and start dictating without reading source code.

#### Acceptance Criteria

9.1 The first-run dashboard or setup page SHALL show Groq and DeepSeek key status, explain what each provider is used for, and state that Groq is required while DeepSeek is optional. It SHALL show a short setup path when required items are missing.

9.2 WHEN the user tries to dictate without a Groq key, the app SHALL direct the user to setup without recording. WHEN the DeepSeek key is missing for a non-`Verbatim` mode, the app SHALL use the raw fallback and show a warning.

9.3 A production build SHALL create a Linux x64 AppImage from a clean checkout using documented commands. The packaged app SHALL start, show its tray icon and dashboard, and run the dictation flow, including clipboard fallback.

9.4 The project README SHALL explain setup, key entry, usage, default shortcuts, data locations, startup on login, Wayland limitations and paste fallback, and common troubleshooting steps.

## Out of Scope for Version 1

- Accounts, sign-in, cloud sync, sharing, and team features.
- Mobile apps and packaged Windows or macOS builds.
- Live streaming transcription during speech.
- Editing text that is already selected in another app.
- Voice commands that control the computer or other apps.
- Billing, subscriptions, or usage dashboards.
- Translation. Cleanup keeps the spoken language.
- Telemetry, analytics, and automatic updates.
- Real-time multi-user or multi-window editing.

## Open Points for Review

- Linux is the first target, as agreed in the plan.
- Automatic paste and hold-to-talk depend on what the Linux Wayland session allows. The design keeps toggle dictation and clipboard copy as the guaranteed path. Task 2.1 measures the real behavior on this machine.
- Initial model names are configuration defaults and will be checked against current provider documentation during implementation.
