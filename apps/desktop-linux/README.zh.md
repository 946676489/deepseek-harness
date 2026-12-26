# Desktop（Linux）

[English](README.md) | 中文

Linux 上 DeepSeek Harness 的 Electron 应用与 Debian 打包。这里的任何东西都不被 macOS 或 Windows 发行版使用；`apps/desktop/` 仍拥有那些平台。

## 包内容

`dsh-harness_<version>_amd64.deb` 在 `/opt/dsh-harness` 下安装自包含应用：

| 路径 | 内容 |
|---|---|
| `opt/dsh-harness/electron/` | Electron 运行时（locale 目录裁剪为 `en-US`、`zh-CN`） |
| `opt/dsh-harness/app/` | `@deepseek-ai/dsh` 运行时，从本地工作区构建用 `pnpm deploy` 部署 |
| `opt/dsh-harness/shell/` | 本包的 Electron 主进程（`main.cjs`） |
| `opt/dsh-harness/icons/` | macOS 风格圆角图标，1024 → 48 px |
| `usr/bin/dsh-harness` | 用 shell 启动 Electron 的启动器 |
| `usr/share/applications/dsh-harness.desktop` | 桌面入口（`StartupWMClass=deepseek-harness`） |
| `usr/share/icons/hicolor/<size>/apps/dsh-harness.png` | 图标主题条目 |
| `usr/share/pixmaps/dsh-harness.png` | 窗口与回退图标 |

包内没有独立的 Node.js 运行时。`src/main.cjs` 用同一个 Electron 可执行文件以 `ELECTRON_RUN_AS_NODE=1` 启动 Host，因此 Host 的 Node 版本就是 Electron 内嵌的那个（Electron 44 → Node 24.22.3，满足仓库的 `engines.node`）。Host 在 OS 选定的端口上绑定 `127.0.0.1`（`--port 0`），打印带鉴权的 `?token=` URL，shell 的单个窗口加载该 URL。

## 要求

- 与仓库根 `package.json` 的 `engines.node` 匹配的 Node.js，以及 `packageManager` 锁定的 `pnpm` 版本——仓库自带的工具链即可。
- 用于图标渲染的 `dpkg-deb` 与带 Pillow 的 Python 3：`apt install dpkg-dev python3-pil`。
- 网络访问，用于首次 `pnpm install`、`pnpm deploy` 拉取本地尚未缓存的 store 包，以及 Electron 的二进制下载。慢速链路下设置 `ELECTRON_MIRROR`（见下文）。

## 构建

```sh
pnpm install                       # brings in this package's electron devDependency
pnpm run desktop:linux:icons       # optional: render icons only, into apps/desktop-linux/build/icons
pnpm run package:desktop:linux     # → apps/desktop-linux/dist/dsh-harness_<version>_amd64.deb
```

`package:desktop:linux` 运行 `scripts/package-deb.mjs`，它搭建上述目录树，写入 `DEBIAN/control`（依赖、安装大小）、`DEBIAN/postinst` 与 `DEBIAN/postrm`，并调用 `dpkg-deb --build --root-owner-group -Zxz`。staging 树落在 `apps/desktop-linux/build/deb/`，可以安全删除；`build/` 与 `dist/` 均被 git 忽略。

`pnpm deploy --prod` 之前，打包会从 `@deepseek-ai/dsh` 出发计算生产 workspace 闭包——包含常规依赖、workspace `peerDependencies` 以及与目标平台兼容的可选 workspace 依赖——并部署这份临时生成的清单。因此新增 workspace peer 会自动进入运行时。部署之后，打包会扫描部署树，如果任何必需的 `peerDependencies` 条目无法在运行时内解析就会失败，让不完整的运行时在打包阶段直接报错，而不是启动加载插件时才暴露。

预发布版本使用 Debian 的 `~` 排序而非 `-`：`0.2.3-alpha.3` 打包为 `0.2.3~alpha.3`，因为 Debian 版本只在 revision 之前允许 `-`。

Electron 的 postinstall 下载 280 MB 运行时。`pnpm-workspace.yaml` 中的 `allowBuilds` 必须保持 `electron: true`；慢速网络下镜像有帮助：

```sh
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ pnpm install --no-frozen-lockfile
```

如果 pnpm 报告 "Already up to date" 而 `apps/desktop-linux/node_modules/electron/dist/` 仍为空，说明下载从未运行；`pnpm rebuild electron` 有时会跳过它，因此直接运行打包的安装器：

```sh
cd apps/desktop-linux/node_modules/electron && ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node install.js
```

## 安装、运行、移除

```sh
sudo apt install ./apps/desktop-linux/dist/dsh-harness_<version>_amd64.deb
dsh-harness                       # or the dock / application-menu icon
sudo apt remove dsh-harness       # postrm unpins the dock entry
```

除了解包之外，`postinst` 把 `opt/dsh-harness/electron/chrome-sandbox` 变为 root 所有的 setuid 二进制（`0755` → `4755`），并把 `dsh-harness.desktop` 追加到拥有图形会话的用户（经 sudo 安装时为 `SUDO_USER`，否则为第一个 `/run/user/<uid>/bus`）的 `org.gnome.shell favorite-apps`。该固定是幂等的；没有可达的图形会话（容器、CI、服务器安装）时跳过。`postrm` 再次移除该条目。

桌面入口的 `StartupWMClass` 必须与 Electron 在 X11 上报告的 class 一致，该 class 由 `productName` 派生（`DeepSeek Harness` → `deepseek-harness`）；Electron 忽略 Chromium 的 `--class` 开关，因此不一致会使固定的启动器与运行中的窗口显示为两个独立的 dock 图标，并在运行窗口的上下文菜单中隐藏 "Add to Favorites"。

在 Ubuntu 默认的 `autohide`/`intellihide` dock 行为下，图标已固定但只在指针到达 dock 边缘时出现；打包从不更改这些设置。

## 不打包运行

```sh
pnpm install
pnpm run desktop:linux:icons
apps/desktop-linux/node_modules/electron/dist/electron apps/desktop-linux/src/main.cjs
```

这要求 `apps/desktop-linux/build/deb/*/opt/dsh-harness/app` 处有已 staging 的运行时，由 `package:desktop:linux` 创建；设置 `DSH_PREFIX` 可改为运行另一个 staged 树。

## 已知限制

- shell 只显示 Host 窗口。来自 `apps/desktop/` 的 Desktop 原生特性——托盘、内嵌平台视图、自动更新、原生菜单——不属于本包。
- 这里只演练了 `amd64`；`arm64` 走同一路径但尚未构建。