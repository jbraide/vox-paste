import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const releaseDir = join(projectRoot, 'release')
const iconPath = join(projectRoot, 'build', 'icon.png')

function argAppImage() {
  const args = process.argv.slice(2)
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--appimage') {
      return args[index + 1] ?? null
    }
    if (arg?.startsWith('--appimage=')) {
      return arg.slice('--appimage='.length)
    }
  }
  return process.env.VOXPASTE_APPIMAGE ?? null
}

function findAppImage() {
  const fromArg = argAppImage()
  if (fromArg) {
    const candidate = resolve(fromArg)
    if (!existsSync(candidate)) {
      throw new Error(`AppImage not found at ${candidate}.`)
    }
    return candidate
  }
  const searchDirs = [releaseDir, projectRoot]
  for (const dir of searchDirs) {
    let names
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    const candidates = names
      .filter((name) => name.endsWith('.AppImage'))
      .map((name) => join(dir, name))
    if (candidates.length > 0) {
      return candidates.sort().at(-1)
    }
  }
  throw new Error(
    'No AppImage found in release/ or the project root. Run "npm run dist" first, or pass --appimage <path>.'
  )
}

function escapeDesktopValue(value) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

const appImage = findAppImage()
console.log(`Using AppImage: ${appImage}`)
if (!existsSync(iconPath)) {
  throw new Error('Missing build/icon.png.')
}

// Keep a stable copy outside the project folder so the launcher still works
// if the project folder moves. Re-run this script after a rebuild.
const installDir = join(homedir(), '.local', 'share', 'vox-paste')
mkdirSync(installDir, { recursive: true })
const installedAppImage = join(installDir, 'VoxPaste.AppImage')
// Replace by rename so an already running app does not hold the target file open.
const stagedAppImage = `${installedAppImage}.new`
copyFileSync(appImage, stagedAppImage)
chmodSync(stagedAppImage, 0o755)
renameSync(stagedAppImage, installedAppImage)
const installedIcon = join(installDir, 'icon.png')
copyFileSync(iconPath, installedIcon)

const desktopEntry = [
  '[Desktop Entry]',
  'Type=Application',
  'Version=1.0',
  'Name=VoxPaste',
  'Comment=Local dictation with Groq transcription and DeepSeek formatting',
  `Exec="${escapeDesktopValue(installedAppImage)}" --no-sandbox --ozone-platform=x11`,
  `Icon=${installedIcon}`,
  'Terminal=false',
  'Categories=Utility;',
  'StartupWMClass=vox-paste',
  'StartupNotify=true',
  ''
].join('\n')

const applicationsDir = join(homedir(), '.local', 'share', 'applications')
mkdirSync(applicationsDir, { recursive: true })
const menuEntryPath = join(applicationsDir, 'vox-paste.desktop')
writeFileSync(menuEntryPath, desktopEntry, { mode: 0o755 })
chmodSync(menuEntryPath, 0o755)

const desktopDir = join(homedir(), 'Desktop')
if (existsSync(desktopDir)) {
  const desktopEntryPath = join(desktopDir, 'VoxPaste.desktop')
  writeFileSync(desktopEntryPath, desktopEntry, { mode: 0o755 })
  chmodSync(desktopEntryPath, 0o755)
  try {
    execFileSync('gio', ['set', desktopEntryPath, 'metadata::trusted', 'true'], { stdio: 'ignore' })
  } catch {
    // Marking as trusted is best effort; the desktop still lists the file.
  }
  console.log(`Desktop launcher: ${desktopEntryPath}`)
}

try {
  execFileSync('update-desktop-database', [applicationsDir], { stdio: 'ignore' })
} catch {
  // Optional cache refresh.
}

// Remove launchers and installed files from the previous product name.
const legacyPaths = [
  join(applicationsDir, 'wispr-flow-alternative.desktop'),
  join(desktopDir, 'Wispr Flow Alternative.desktop'),
  join(homedir(), '.local', 'share', 'wispr-flow-alternative')
]
for (const legacyPath of legacyPaths) {
  if (legacyPath !== installDir) {
    try {
      rmSync(legacyPath, { recursive: true, force: true })
    } catch {
      // Cleanup of old launcher files is best effort.
    }
  }
}

console.log(`AppImage installed: ${installedAppImage}`)
console.log(`Menu launcher: ${menuEntryPath}`)
