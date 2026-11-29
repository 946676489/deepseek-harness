# Desktop (Linux)

Electron shell and Debian packaging for DeepSeek Harness on Linux.

- `src/main.cjs` — Electron main process. Starts the Host with this same Electron executable in
  Node mode (`ELECTRON_RUN_AS_NODE`), reads the authenticated URL the Host prints, and shows it in
  one application window. No standalone Node.js runtime ships in the package.
- `scripts/make-icons.py` — masks `apps/desktop/resources/icon.png` into macOS-style rounded
  (squircle) icons at the sizes an icon theme needs.
- `scripts/package-deb.mjs` — stages `/opt/dsh-harness` (Electron + the published
  `@deepseek-ai/dsh` runtime + this shell), the launcher, desktop entry, icons and maintainer
  scripts, then builds the `.deb` with `dpkg-deb`.

## Build a Debian package

```sh
pnpm install                                  # provides this package's electron devDependency
pnpm run package:desktop:linux                # → apps/desktop-linux/dist/dsh-harness_<version>_amd64.deb
```

`postinst` pins `dsh-harness.desktop` to the GNOME dock of the user installing the package (skipped
when no graphical session is reachable), and `postrm` removes it again.

## Run without packaging

```sh
pnpm install
pnpm --filter @deepseek-ai/dsh-desktop-linux run icons
apps/desktop-linux/node_modules/electron/dist/electron apps/desktop-linux/src/main.cjs
```

The run-in-place mode expects the runtime at `apps/desktop-linux/build/deb/*/opt/dsh-harness/app`;
packaging creates it.
