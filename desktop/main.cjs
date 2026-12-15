const { app, BrowserWindow, Menu, nativeTheme, net, protocol, session, shell, safeStorage, ipcMain } = require('electron')
const { createDiscord } = require('./discord.cjs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const origin = 'capflare://app'
const site = path.join(__dirname, app.isPackaged ? 'web' : '../web')
// The renderer's inline import map is generated alongside this CSP hash.
const { importMapHash } = require(path.join(site, 'release.json'))
if (!/^sha256-[A-Za-z0-9+/]{43}=$/.test(importMapHash)) throw new Error('Invalid web release manifest')
const externalHosts = new Set([
  'dexscreener.com', 'geckoterminal.com', 'www.geckoterminal.com', 'capflare.justloofy.dev',
  'phantom.com', 'help.phantom.com', 'solscan.io', 'www.coingecko.com', 'jup.ag', 'pumpdata.fun'
])

// Standard origin semantics give the bundled modules and localStorage a stable
// origin. Keep Chromium's normal CORS checks and avoid granting file:// access.
protocol.registerSchemesAsPrivileged([{
  scheme: 'capflare',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}])

function serveAsset(request) {
  const url = new URL(request.url)
  const file = url.pathname.slice(1) || 'index.html'
  // Only static files beneath web/. Exclude encoded separators, drive names,
  // backslashes, dot directories, and Windows alternate data streams.
  if (request.method !== 'GET' || url.host !== 'app' ||
      !/^(?:[\w-]+\/)*[\w-][\w.-]*\.(?:html|js|mjs|css|svg|png|webp|ico|woff2?|json|webmanifest)$/.test(file)) {
    return new Response('Not found', { status: 404 })
  }
  return net.fetch(pathToFileURL(path.join(site, file)).href)
    .catch(() => new Response('Not found', { status: 404 }))
}

function openLink(raw) {
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return
  const project = url.hostname === 'github.com' && /^\/whimsyman\/capflare(?:\/|$)/.test(url.pathname)
  if (project || externalHosts.has(url.hostname)) {
    shell.openExternal(url.href).catch(error => console.error('Unable to open link', error))
  }
}

function allowPermission(permission, source) {
  return (source === origin || source.startsWith(origin + '/')) &&
    (permission === 'clipboard-sanitized-write' || permission === 'notifications')
}

function launch() {
  app.setAppUserModelId('dev.justloofy.capflare')
  nativeTheme.themeSource = 'dark'
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' },
      { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }
    ] },
    { role: 'windowMenu' }
  ]))
  protocol.handle('capflare', serveAsset)

  const browser = session.defaultSession
  browser.setPermissionCheckHandler((_, permission, source) => allowPermission(permission, source))
  browser.setPermissionRequestHandler((_, permission, done, details) =>
    done(details.isMainFrame && allowPermission(permission, details.requestingUrl)))
  browser.on('will-download', (event, item) => {
    if (!item.getURL().startsWith('blob:capflare://app/') || !item.getFilename().endsWith('.json')) event.preventDefault()
  })
  browser.webRequest.onHeadersReceived({ urls: ['capflare://app/*'] }, (details, done) => {
    done({ responseHeaders: {
      ...details.responseHeaders,
      'Content-Security-Policy': [
        `default-src 'none'; script-src 'self' '${importMapHash}'; style-src 'self' 'unsafe-inline'; font-src 'self'; ` +
        "img-src 'self' data: https:; connect-src 'self' https:; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      ]
    } })
  })

  const window = new BrowserWindow({
    width: 1450, height: 940, minWidth: 760, minHeight: 520,
    title: 'Capflare',
    autoHideMenuBar: true,
    backgroundColor: '#0a0e17',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Keep the minute scanner and opted-in alerts active when minimized.
      backgroundThrottling: false
    }
  })
  const discord = createDiscord({
    storage: safeStorage, file: path.join(app.getPath('userData'), 'discord.bin')
  })
  for (const action of ['configured', 'save', 'send']) {
    ipcMain.handle('discord:' + action, async (event, value) => {
      try {
        const frame = event.senderFrame
        if (!frame || event.sender !== window.webContents || frame !== event.sender.mainFrame ||
            frame.origin !== origin || frame.url.split('#')[0] !== origin + '/index.html') return false
        return await discord[action](value)
      } catch {
        return false
      }
    })
  }
  const focusApp = () => {
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  ipcMain.on('notification:open', event => {
    if (event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame &&
        event.senderFrame?.origin === origin) focusApp()
  })
  app.on('second-instance', focusApp)
  window.webContents.on('will-navigate', event => {
    event.preventDefault()
    openLink(event.url)
  })
  window.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url)
    return { action: 'deny' }
  })
  window.loadURL(origin + '/index.html')
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.whenReady().then(launch)
  app.on('window-all-closed', () => app.quit())
}
