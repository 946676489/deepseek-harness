# Desktop (Linux)

English | [中文](README.zh.md)

Electron application and Debian packaging for DeepSeek Harness on Linux. Nothing here is used by
the macOS or Windows releases; `apps/desktop/` still owns those.

## What the package contains

`dsh-harness_<version>_amd64.deb` installs a self-contained application under `/opt/dsh-harness`:

| Path | Contents |
|---|---|
| `opt/dsh-harness/electron/` | Electron runtime (locale catalogs trimmed to `en-US`, `zh-CN`) |
| `opt/dsh-harness/app/` | The `@deepseek-ai/dsh` runtime, deployed with `pnpm deploy` from the local workspace build |
| `opt/dsh-harness/shell/` | This package's Electron main process (`main.cjs`) |
| `opt/dsh-harness/icons/` | macOS-style rounded icons at 1024 → 48 px |
| `usr/bin/dsh-harness` | Launcher that starts Electron with the shell |
| `usr/share/applications/dsh-harness.desktop` | Desktop entry (`StartupWMClass=deepseek-harness`) |
| `usr/share/icons/hicolor/<size>/apps/dsh-harness.png` | Icon-theme entries |
| `usr/share/pixmaps/dsh-harness.png` | Window and fallback icon |

There is no standalone Node.js runtime in the package. `src/main.cjs` starts the Host with
`ELECTRON_RUN_AS_NODE=1` using the same Electron executable, so the Host's Node version is the one
Electron embeds (Electron 44 → Node 24.22.3, which satisfies the repository's `engines.node`). The
Host binds `127.0.0.1` on a port the OS picks (`--port 0`), prints an authenticated `?token=` URL,
and the shell's single window loads that URL.

## Requirements

- Node.js matching `engines.node` in the repository root `package.json`, and the `pnpm` version
  `packageManager` pins — the repository's own toolchain is enough.
- `dpkg-deb` and Python 3 with Pillow for icon rendering: `apt install dpkg-dev python3-pil`.
- Network access for the first `pnpm install`, for `pnpm deploy` store packages that are not yet
  cached locally, and for Electron's binary download. Behind a slow link set `ELECTRON_MIRROR`
  (see below).

## Build

```sh
pnpm install                       # brings in this package's electron devDependency
pnpm run desktop:linux:icons       # optional: render icons only, into apps/desktop-linux/build/icons
pnpm run package:desktop:linux     # → apps/desktop-linux/dist/dsh-harness_<version>_amd64.deb
```

`package:desktop:linux` runs `scripts/package-deb.mjs`, which stages the tree above, writes
`DEBIAN/control` (dependencies, installed size), `DEBIAN/postinst` and `DEBIAN/postrm`, and calls
`dpkg-deb --build --root-owner-group -Zxz`. The staging tree lands in `apps/desktop-linux/build/deb/`
and is safe to delete; both `build/` and `dist/` are ignored by git.

Before `pnpm deploy --prod`, packaging computes the production workspace closure rooted at
`@deepseek-ai/dsh` — regular dependencies, workspace `peerDependencies`, and optional workspace
dependencies compatible with the target — and deploys that generated temporary manifest. A new
workspace peer therefore enters the runtime automatically. After deployment, packaging scans the
deployed tree and fails if any required `peerDependencies` entry cannot resolve inside the runtime,
so an incomplete runtime fails the build instead of breaking plugin loading at startup.

Prerelease versions use Debian's `~` sorting instead of `-`: `0.2.3-alpha.3` is packaged as
`0.2.3~alpha.3`, because a Debian version may only contain `-` before the revision.

Electron's postinstall downloads the 280 MB runtime. `allowBuilds` in `pnpm-workspace.yaml` must keep
`electron: true`, and on a slow network the mirror helps:

```sh
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ pnpm install --no-frozen-lockfile
```

If pnpm reports "Already up to date" and `apps/desktop-linux/node_modules/electron/dist/` stays
empty, the download never ran; `pnpm rebuild electron` sometimes skips it, so run the packaged
installer directly:

```sh
cd apps/desktop-linux/node_modules/electron && ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node install.js
```

## Install, run, remove

```sh
sudo apt install ./apps/desktop-linux/dist/dsh-harness_<version>_amd64.deb
dsh-harness                       # or the dock / application-menu icon
sudo apt remove dsh-harness       # postrm unpins the dock entry
```

Beyond unpacking, `postinst` makes `opt/dsh-harness/electron/chrome-sandbox` a root-owned setuid
binary (`0755` → `4755`) and appends `dsh-harness.desktop` to `org.gnome.shell favorite-apps` for
the user owning the graphical session — `SUDO_USER` when installed through sudo, otherwise the first
`/run/user/<uid>/bus`. The pin is idempotent and is skipped when no graphical session is reachable
(containers, CI, server installs). `postrm` removes the entry again.

The desktop entry's `StartupWMClass` must match the class Electron reports on X11, which is derived
from `productName` (`DeepSeek Harness` → `deepseek-harness`); Chromium's `--class` switch is ignored
by Electron, so a mismatch shows the pinned launcher and the running window as two separate dock
icons and hides "Add to Favorites" from the running window's context menu.

Under Ubuntu's default `autohide`/`intellihide` dock behavior the icon is pinned but only appears
when the pointer reaches the dock edge; packaging never changes those settings.

## Run without packaging

```sh
pnpm install
pnpm run desktop:linux:icons
apps/desktop-linux/node_modules/electron/dist/electron apps/desktop-linux/src/main.cjs
```

This expects a staged runtime at `apps/desktop-linux/build/deb/*/opt/dsh-harness/app`, which
`package:desktop:linux` creates; set `DSH_PREFIX` to run a staged tree instead.

## Known limitations

- The shell shows only the Host window. Native Desktop features from `apps/desktop/` — tray,
  embedded platform views, auto-update, native menus — are not part of this package.
- Only `amd64` is exercised here; `arm64` follows the same path but has not been built.
