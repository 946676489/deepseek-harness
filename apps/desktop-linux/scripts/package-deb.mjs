/**
 * Assemble a Debian package for the Linux Electron build.
 *
 * The payload carries Electron itself plus the `@deepseek-ai/dsh` runtime deployed from this
 * workspace build; the Host runs under this Electron executable in Node mode, so no standalone
 * Node.js runtime is shipped.
 * `postinst` makes the sandbox helper setuid and pins the application to the GNOME dock for the
 * user who installed it.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { selectWorkspaceRuntimeClosure, verifyDeployedRuntimePeers } from './runtime-closure.mjs'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = join(SCRIPTS, '..')
const REPOSITORY_ROOT = join(PACKAGE_ROOT, '..', '..')

const APP_ID = 'dsh-harness'
const PRODUCT_NAME = 'DeepSeek Harness'
/**
 * The X11 `WM_CLASS` Electron actually reports. Electron derives it from `productName`
 * (lowercased, spaces replaced by `-`) and ignores Chromium's `--class` switch, so GNOME only
 * groups the running window with the dock launcher when the desktop entry advertises this class.
 */
const WM_CLASS = PRODUCT_NAME.toLowerCase().replace(/\s+/gu, '-')
const PREFIX = '/opt/dsh-harness'
const ELECTRON_LOCALES = new Set(['en-US.pak', 'zh-CN.pak'])

/**
 * Run one command and fail the build when it exits nonzero.
 * @param {string} command - Executable name or path.
 * @param {readonly string[]} args - Arguments.
 * @param {string} [cwd] - Working directory.
 */
function run(command, args, cwd = REPOSITORY_ROOT) {
  process.stdout.write(`package-deb: ${command} ${args.join(' ')}\n`)
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`package-deb: ${command} exited with ${String(result.status)}`)
}

/**
 * Recursively sum file sizes, matching dpkg's Installed-Size (KiB).
 * @param {string} path - Directory to measure.
 * @returns {number} Size in KiB.
 */
function installedSize(path) {
  let total = 0
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const target = join(current, entry.name)
      if (entry.isDirectory()) walk(target)
      else if (entry.isFile()) total += statSync(target).size
    }
  }
  walk(path)
  return Math.ceil(total / 1024)
}

/** @type {string} */
const { version } = JSON.parse(readFileSync(join(REPOSITORY_ROOT, 'package.json'), 'utf8'))
// Debian versions cannot contain '-' before the revision, so a prerelease uses '~'.
const debVersion = version.replace(/-/g, '~')
const arch = process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : undefined
if (arch === undefined) throw new Error(`package-deb: unsupported architecture ${process.arch}`)

const buildRoot = join(PACKAGE_ROOT, 'build')
const stage = join(buildRoot, 'deb', `${APP_ID}_${debVersion}_${arch}`)
const dist = join(PACKAGE_ROOT, 'dist')
const payload = join(stage, PREFIX)

rmSync(stage, { recursive: true, force: true })
mkdirSync(payload, { recursive: true })

// 1. Application runtime: compute the workspace closure rooted at the CLI package, including
// workspace peers, then deploy that generated package so working-tree changes ship in the payload.
// The temporary manifest and lockfile importer exist only for this deploy invocation.
const runtime = join(payload, 'app')
const deployPackageName = '@deepseek-ai/dsh-linux-runtime-deploy'
const deployPackage = join(REPOSITORY_ROOT, 'apps', 'dsh-linux-runtime-deploy')
const lockfilePath = join(REPOSITORY_ROOT, 'pnpm-lock.yaml')
const originalLockfile = readFileSync(lockfilePath)
const runtimeClosure = selectWorkspaceRuntimeClosure(REPOSITORY_ROOT, ['@deepseek-ai/dsh'], {
  platform: 'linux',
  arch: process.arch,
})
rmSync(deployPackage, { recursive: true, force: true })
mkdirSync(deployPackage, { recursive: true })
writeFileSync(join(deployPackage, 'package.json'), `${JSON.stringify({
  name: deployPackageName,
  version: '0.0.0',
  private: true,
  dependencies: Object.fromEntries(runtimeClosure.map(name => [name, 'workspace:*'])),
}, null, 2)}\n`)
try {
  run('pnpm', [
    'install', '--lockfile-only', '--ignore-scripts', '--no-frozen-lockfile',
    '--prefer-offline', '--reporter=append-only',
  ], REPOSITORY_ROOT)
  const deploy = spawnSync('pnpm', ['--filter', deployPackageName, 'deploy', '--prod', runtime], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
  })
  process.stdout.write(deploy.stdout ?? '')
  process.stderr.write(deploy.stderr ?? '')
  if (deploy.error !== undefined) throw deploy.error
  if (deploy.status !== 0) {
    // pnpm 12 exits nonzero when a deployed dependency carries an ignored build script even though
    // the deployed tree is complete; the npm step this replaced skipped the same script, so continue.
    const output = `${deploy.stdout ?? ''}${deploy.stderr ?? ''}`
    if (!output.includes('ERR_PNPM_IGNORED_BUILDS')) {
      throw new Error(`package-deb: pnpm deploy exited with ${String(deploy.status)}`)
    }
    process.stdout.write('package-deb: ignored build script noted; deployed tree is complete\n')
  }
  for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    rmSync(join(runtime, file), { force: true })
  }
  verifyDeployedRuntimePeers(runtime)
} finally {
  writeFileSync(lockfilePath, originalLockfile)
  rmSync(deployPackage, { recursive: true, force: true })
}

// 2. Electron itself, with unused locale catalogs dropped.
const electronDist = join(PACKAGE_ROOT, 'node_modules', 'electron', 'dist')
if (!existsSync(join(electronDist, 'electron'))) {
  throw new Error('package-deb: missing electron — run `pnpm install` in the repository root first')
}
const electronTarget = join(payload, 'electron')
cpSync(electronDist, electronTarget, { recursive: true, dereference: true })
const locales = join(electronTarget, 'locales')
if (existsSync(locales)) {
  for (const entry of readdirSync(locales)) {
    if (!ELECTRON_LOCALES.has(entry)) rmSync(join(locales, entry), { force: true })
  }
}

// 3. The Electron shell that starts the Host and opens the window.
const shell = join(payload, 'shell')
cpSync(join(PACKAGE_ROOT, 'src'), shell, { recursive: true })
writeFileSync(join(shell, 'package.json'), `${JSON.stringify({
  name: APP_ID,
  productName: PRODUCT_NAME,
  version,
  main: 'main.cjs',
  private: true,
}, null, 2)}\n`)

// 4. Icons (macOS-style rounded artwork) and the icon-theme tree.
const icons = join(payload, 'icons')
run('/usr/bin/python3', [join(SCRIPTS, 'make-icons.py'), '--out', icons])
const hicolor = join(stage, 'usr', 'share', 'icons', 'hicolor')
for (const entry of readdirSync(icons)) {
  const source = join(icons, entry, 'apps', `${APP_ID}.png`)
  if (!existsSync(source)) continue
  const target = join(hicolor, entry, 'apps')
  mkdirSync(target, { recursive: true })
  cpSync(source, join(target, `${APP_ID}.png`))
}
mkdirSync(join(stage, 'usr', 'share', 'pixmaps'), { recursive: true })
cpSync(join(icons, 'icon.png'), join(stage, 'usr', 'share', 'pixmaps', `${APP_ID}.png`))

// 5. Launcher and desktop entry.
mkdirSync(join(stage, 'usr', 'bin'), { recursive: true })
writeFileSync(join(stage, 'usr', 'bin', APP_ID), `#!/bin/sh
set -eu
export DSH_PREFIX=${PREFIX}
exec ${PREFIX}/electron/electron --class=${WM_CLASS} ${PREFIX}/shell "$@"
`, { mode: 0o755 })
chmodSync(join(stage, 'usr', 'bin', APP_ID), 0o755)

mkdirSync(join(stage, 'usr', 'share', 'applications'), { recursive: true })
writeFileSync(join(stage, 'usr', 'share', 'applications', `${APP_ID}.desktop`), `[Desktop Entry]
Type=Application
Name=DeepSeek Harness
GenericName=AI Agent Harness
Comment=DeepSeek Harness 智能体工作台
Exec=${PREFIX}/electron/electron --class=${WM_CLASS} ${PREFIX}/shell %U
Icon=${APP_ID}
Terminal=false
Categories=Development;Utility;
StartupNotify=true
StartupWMClass=${WM_CLASS}
`)

// 6. Maintainer scripts: sandbox permissions, dock pinning, and its removal.
mkdirSync(join(stage, 'DEBIAN'), { recursive: true })
const dockScript = (action) => `#!/bin/sh
set -e
# The renderer sandbox helper must stay root-owned setuid; Electron runs
# unsandboxed without it.
sandbox=${PREFIX}/electron/chrome-sandbox
if [ -f "$sandbox" ]; then
  chown root:root "$sandbox"
  chmod 4755 "$sandbox"
fi
gtk-update-icon-cache -f -t /usr/share/icons/hicolor >/dev/null 2>&1 || true
update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
user="\${SUDO_USER:-}"
if [ -z "$user" ]; then
  for bus in /run/user/*/bus; do
    [ -S "$bus" ] || continue
    candidate=$(getent passwd "$(basename "$(dirname "$bus")")" | cut -d: -f1)
    [ -n "$candidate" ] || continue
    user="$candidate"
    break
  done
fi
if [ -z "$user" ] || [ "$user" = root ]; then exit 0; fi
uid=$(id -u "$user") || exit 0
bus="/run/user/$uid/bus"
[ -S "$bus" ] || exit 0
runuser -u "$user" -- env DBUS_SESSION_BUS_ADDRESS="unix:path=$bus" /usr/bin/python3 - ${action} <<'PY'
import ast, subprocess, sys
action = sys.argv[1]
current = subprocess.run(["gsettings", "get", "org.gnome.shell", "favorite-apps"],
                         capture_output=True, text=True).stdout.strip() or "[]"
try:
    apps = list(ast.literal_eval(current))
except (SyntaxError, ValueError):
    sys.exit(0)
entry = "${APP_ID}.desktop"
if action == "pin" and entry not in apps:
    apps.append(entry)
elif action == "unpin" and entry in apps:
    apps = [item for item in apps if item != entry]
else:
    sys.exit(0)
subprocess.run(["gsettings", "set", "org.gnome.shell", "favorite-apps", str(apps)], check=False)
PY
exit 0
`
// Remove the old runtime tree before unpack so upgrades can replace the package's
// node_modules layout without dpkg leaving stale directories behind.
writeFileSync(join(stage, 'DEBIAN', 'preinst'), `#!/bin/sh
set -e
rm -rf ${PREFIX}/app
exit 0
`, { mode: 0o755 })
writeFileSync(join(stage, 'DEBIAN', 'postinst'), dockScript('pin'), { mode: 0o755 })
writeFileSync(join(stage, 'DEBIAN', 'postrm'), dockScript('unpin'), { mode: 0o755 })
chmodSync(join(stage, 'DEBIAN', 'preinst'), 0o755)
chmodSync(join(stage, 'DEBIAN', 'postinst'), 0o755)
chmodSync(join(stage, 'DEBIAN', 'postrm'), 0o755)

writeFileSync(join(stage, 'DEBIAN', 'control'), `Package: ${APP_ID}
Version: ${debVersion}
Architecture: ${arch}
Maintainer: DeepSeek Harness Linux packaging <noreply@example.com>
Installed-Size: ${installedSize(stage)}
Depends: libgtk-3-0, libnss3, libasound2, libgbm1, libdrm2, libxkbcommon0, libxss1, libxtst6, libatk-bridge2.0-0, libcups2, xdg-utils
Recommends: fonts-noto-cjk
Section: devel
Priority: optional
Description: DeepSeek Harness desktop application
 DeepSeek Harness (dsh) 本地 AI 智能体工作台。本包含 Electron 运行时与应用，
 安装后从应用菜单或 dock 启动，界面在独立应用窗口中呈现。
`)

mkdirSync(dist, { recursive: true })
const artifact = join(dist, `${APP_ID}_${debVersion}_${arch}.deb`)
rmSync(artifact, { force: true })
run('dpkg-deb', ['--build', '--root-owner-group', '-Zxz', stage, artifact], PACKAGE_ROOT)
process.stdout.write(`package-deb: ${repoRelative(artifact)} (${(statSync(artifact).size / 1048576).toFixed(1)} MiB)\n`)

/**
 * Render a path relative to the repository for copy-pasteable output.
 * @param {string} path - Absolute path.
 * @returns {string} Repository-relative path.
 */
function repoRelative(path) {
  return relative(REPOSITORY_ROOT, path) || path
}
