# Agent Install Guide: VoxPaste on a New Linux Computer

This file is for an AI agent or a careful user who must install VoxPaste on another Linux computer. Follow the steps in order. Each step has a check.

Install repository: `https://github.com/jbraide/vox-paste-install`
Source code repository: `https://github.com/jbraide/vox-paste`

Release file in the install repository: `VoxPaste-0.2.0-x86_64.AppImage` (Linux x64).

Tested desktop: Wayland with Pantheon (elementary OS). X11 desktops work with the same AppImage. Other architectures are not built.

## 1. Check the computer

```bash
uname -m                      # must print x86_64
cat /etc/os-release           # read the distro name
echo "$XDG_SESSION_TYPE"      # wayland or x11
echo "$XDG_CURRENT_DESKTOP"
```

Stop and tell the user if `uname -m` is not `x86_64`. The release has no arm64 build.

## 2. Install system packages

Debian/Ubuntu family:

```bash
sudo apt-get update
sudo apt-get install -y libfuse2t64 ydotool wtype xdotool gsettings-desktop-schemas libglib2.0-bin
```

Notes:

- On older releases the FUSE package is `libfuse2` instead of `libfuse2t64`. Check with `apt-cache policy libfuse2t64 libfuse2`.
- `libglib2.0-bin` provides `gsettings` and `gdbus`.
- `ydotool`, `wtype`, and `xdotool` are paste helpers. The app tries them in that order. The clipboard always works, so these helpers are best effort.
- On Fedora: `sudo dnf install -y fuse-libs ydotool wtype xdotool glib2`. On Arch: `sudo pacman -S --needed fuse2 ydotool wtype xdotool glib2`.

Check:

```bash
command -v gsettings gdbus ydotool wtype xdotool
```

## 3. Download the AppImage from GitHub

Use the GitHub CLI if it is installed and signed in:

```bash
gh release download v0.2.0 --repo jbraide/vox-paste-install --pattern 'VoxPaste-*.AppImage*' --dir "$HOME/Downloads"
```

Or use curl for the public release:

```bash
mkdir -p "$HOME/Downloads"
curl -L -o "$HOME/Downloads/VoxPaste-0.2.0-x86_64.AppImage" \
  https://github.com/jbraide/vox-paste-install/releases/download/v0.2.0/VoxPaste-0.2.0-x86_64.AppImage
curl -L -o "$HOME/Downloads/VoxPaste-0.2.0-x86_64.AppImage.sha256" \
  https://github.com/jbraide/vox-paste-install/releases/download/v0.2.0/VoxPaste-0.2.0-x86_64.AppImage.sha256
```

Verify the checksum:

```bash
cd "$HOME/Downloads"
sha256sum -c VoxPaste-0.2.0-x86_64.AppImage.sha256
```

Check: the line must end in `OK`.

## 4. Install the launcher from the repository

The launcher script and the icon are in the install repository. Clone it:

```bash
git clone https://github.com/jbraide/vox-paste-install.git "$HOME/vox-paste-install"
cd "$HOME/vox-paste-install"
node scripts/install-linux-launcher.mjs --appimage "$HOME/Downloads/VoxPaste-0.2.0-x86_64.AppImage"
```

If Node.js is not installed, use the extracted AppImage copy instead: skip `node` and run the commands below with the AppImage path directly, or install Node.js 22 or newer first.

The script:

- copies the AppImage to `~/.local/share/vox-paste/VoxPaste.AppImage` and sets mode 755;
- copies the icon to `~/.local/share/vox-paste/icon.png`;
- writes `~/.local/share/applications/vox-paste.desktop` and, if the folder exists, `~/Desktop/VoxPaste.desktop`;
- marks the Desktop file as trusted when `gio` is available.

Check:

```bash
test -x "$HOME/.local/share/vox-paste/VoxPaste.AppImage" && echo installed
cat "$HOME/.local/share/applications/vox-paste.desktop"
```

## 5. Give `ydotool` access to `/dev/uinput` (automatic paste)

This step needs administrator rights. Ask the user to approve it, or ask the user to run the block themselves.

```bash
echo 'KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"' | \
  sudo tee /etc/udev/rules.d/60-vox-paste-uinput.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=misc --sysname-match=uinput
```

Check (log out and back in if the next command fails):

```bash
test -w /dev/uinput && echo uinput-ok
```

If `/dev/uinput` is still not writable, the app still works. It copies text to the clipboard and shows `Copied. Press Ctrl+V.` Automatic paste stays off.

## 6. Start VoxPaste

```bash
setsid "$HOME/.local/share/vox-paste/VoxPaste.AppImage" --no-sandbox --ozone-platform=x11 --hidden >/dev/null 2>&1 &
sleep 3
tail -n 10 "$HOME/.config/vox-paste/logs/app.log"
```

The log must show `app_started`, `paste_backend`, and `shortcut_registration` with outcome `registered`. With `uinput-ok`, `paste_backend` should be `ydotool`.

The app uses the X11 backend on purpose. On Wayland desktops with Pantheon, Electron's native Wayland clipboard did not reach Wayland apps and the overlay took focus. Under XWayland the clipboard syncs and the overlay stays non-focusable.

## 7. Check the global shortcut

On Wayland desktops without the GlobalShortcuts portal, the app writes a desktop custom shortcut with `gsettings`:

```bash
gsettings get org.gnome.settings-daemon.plugins.media-keys custom-keybindings
```

The list should include `/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/vox-paste/`. The default shortcut is `Ctrl+Shift+Space`. The shortcut launches the app with `--toggle`. The running app receives the request through Electron's single-instance channel. If the desktop ignores GNOME custom shortcuts, use the tray icon or the Dashboard buttons.

## 8. Enter API keys (user action)

The agent cannot know the user's API keys. Open the dashboard from the tray icon or run:

```bash
setsid "$HOME/.local/share/vox-paste/VoxPaste.AppImage" --no-sandbox --ozone-platform=x11 >/dev/null 2>&1 &
```

In **Setup**, the user pastes keys:

- Groq key: needed for the default transcription provider.
- OpenRouter key: needed for OpenRouter transcription or cleanup.
- DeepSeek key: needed for DeepSeek cleanup, optional.

Keys go to the main process once and are never shown again. They are stored encrypted only when the system keyring gives real encryption. If the app says keys are memory-only, the keyring is missing or uses `basic_text`; keys then last for one session. Install and unlock a keyring (for example `gnome-keyring`) to keep keys across restarts.

## 9. Optional: configure providers and models

In **Settings**:

1. Choose **Transcription provider** (Groq or OpenRouter) and **Cleanup provider** (DeepSeek or OpenRouter).
2. In **Models**, use **Pull models from ...** to load the provider model list. This needs the saved key for Groq or DeepSeek. OpenRouter lists public models and uses the key when set.
3. Switch on the models you want. Switched-on models appear in the model selectors.
4. Select the transcription model and cleanup model, then select **Save settings**.

Defaults work without pulling models: Groq `whisper-large-v3-turbo`, DeepSeek `deepseek-flash`, OpenRouter transcription `openai/whisper-large-v3`, OpenRouter cleanup `openai/gpt-4o-mini`.

## 10. Optional: start on login

Turn on **Start on login** in Settings. The app writes `~/.config/autostart/vox-paste.desktop` and starts hidden in the tray.

## 11. Build from source (only if there is no release file)

Requirements: Node.js 22 or newer and npm.

```bash
git clone https://github.com/jbraide/vox-paste.git "$HOME/vox-paste"
cd "$HOME/vox-paste"
npm ci
npm run typecheck
npm test
npm run dist
node scripts/install-linux-launcher.mjs
```

`npm run dist` builds `release/VoxPaste-0.2.0-x86_64.AppImage`. The launcher script installs the newest AppImage in `release/`.

If the AppImage does not start because FUSE is missing, run it with `--appimage-extract-and-run`.

## 12. Final checks

- [ ] `~/.local/share/vox-paste/VoxPaste.AppImage` exists and is executable.
- [ ] `~/.local/share/applications/vox-paste.desktop` exists.
- [ ] `~/.config/vox-paste/logs/app.log` shows `app_started` and `shortcut_registration` outcome `registered`.
- [ ] A test dictation copies text and the overlay shows a result.
- [ ] Automatic paste works, or the user knows to press Ctrl+V.
- [ ] Keys survive a restart when the keyring is available.

## Limits to tell the user

- Hold-to-talk needs key-release events. On Pantheon Wayland no backend provides them, so toggle mode is used.
- Automatic paste is best effort. The clipboard path always works.
- Only Linux x64 AppImages are built.
- Logs hold event names and allowed metadata only. They never hold API keys, prompts, transcripts, or audio.
