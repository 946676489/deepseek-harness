/**
 * Electron main process for the Linux desktop build.
 *
 * The dsh Host runs as a child process under this same Electron executable in Node mode
 * (`ELECTRON_RUN_AS_NODE`), so the package carries no separate Node.js runtime. The window
 * loads the Host's own authenticated UI URL, which the Host prints once it is listening.
 */
const { app, BrowserWindow, dialog, shell } = require('electron')
const { spawn } = require('node:child_process')
const path = require('node:path')

const PREFIX = process.env.DSH_PREFIX || path.resolve(__dirname, '..')
const RUNTIME = path.join(PREFIX, 'app')
const ENTRY = path.join(RUNTIME, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
const ICON = path.join(PREFIX, 'icons', '512x512', 'apps', 'dsh-harness.png')

/**
 * Whether a URL uses the ordinary web protocols the system browser can open.
 * @param {string} value - Candidate URL.
 * @returns {boolean} True for http and https.
 */
function isHttp(value) {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Whether a renderer-initiated navigation targets the Host UI this window already shows.
 * The authenticated page keeps its token-bearing and token-free URLs on one origin, so
 * same-origin navigations stay in the window while anything else belongs to the browser.
 * @param {string} target - Navigation target URL.
 * @returns {boolean} True when the window should perform the navigation itself.
 */
function staysInApp(target) {
  try {
    const destination = new URL(target)
    const current = new URL(window.webContents.getURL())
    return destination.origin === current.origin && destination.protocol === current.protocol
  } catch {
    return false
  }
}

/** @type {import('node:child_process').ChildProcess | undefined} */
let host
/** @type {BrowserWindow | undefined} */
let window
let quitting = false

/**
 * Start the dsh Web Host and resolve once it prints its authenticated URL.
 * @returns {Promise<string>} The `?token=` URL the window should load.
 */
function startHost() {
  return new Promise((resolve, reject) => {
    host = spawn(process.execPath, [ENTRY, 'web', '--no-open', '--host', '0.0.0.0', '--port', '30999',
      '--public-url', 'http://127.0.0.1:30999/', '--trusted-host', '100.64.0.6:30999', '192.168.3.161:30999'], {
      cwd: RUNTIME,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_DESKTOP: '1', DSH_ALLOW_WILDCARD: '1', DSH_WEB_TOKEN_ANY: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const timer = setTimeout(() => reject(new Error('timed out after 60s waiting for the Host URL')), 60_000)
    let buffered = ''
    host.stdout.on('data', (chunk) => {
      buffered += chunk.toString()
      const match = buffered.match(/dsh web:\s*(http:\/\/\S+)/u)
      if (match === null) return
      clearTimeout(timer)
      resolve(match[1])
    })
    host.stderr.on('data', (chunk) => process.stderr.write(chunk))
    host.once('error', (error) => { clearTimeout(timer); reject(error) })
    host.once('exit', (code, signal) => {
      clearTimeout(timer)
      if (quitting) return
      reject(new Error(`dsh web exited (code ${String(code)}, signal ${String(signal)})`))
    })
  })
}

/** Stop the Host child once, tolerating an already-exited process. */
function stopHost() {
  if (host === undefined || host.exitCode !== null) return
  host.kill('SIGTERM')
}

async function open() {
  const url = await startHost()
  window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'DeepSeek Harness',
    icon: ICON,
    autoHideMenuBar: true,
    backgroundColor: '#1e1e1e',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  window.setMenuBarVisibility(false)
  // Links inside the UI belong to the system browser: ordinary window.open popups (Chat
  // Markdown links among them) are handed to the default browser, while the preopened
  // about:blank tab that account sign-in navigates itself stays in the application.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank') return { action: 'allow' }
    if (isHttp(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, target) => {
    if (staysInApp(target)) return
    event.preventDefault()
    if (isHttp(target)) void shell.openExternal(target)
  })
  window.on('closed', () => { window = undefined })
  await window.loadURL(url)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window !== undefined) {
      if (window.isMinimized()) window.restore()
      window.focus()
    }
  })
  app.on('window-all-closed', () => {
    quitting = true
    stopHost()
    app.quit()
  })
  app.on('before-quit', () => { quitting = true; stopHost() })
  process.on('exit', stopHost)
  app.whenReady().then(open).catch((error) => {
    dialog.showErrorBox('DeepSeek Harness', `${String(error)}\n\nRUNTIME=${RUNTIME}`)
    quitting = true
    stopHost()
    app.quit()
  })
}
