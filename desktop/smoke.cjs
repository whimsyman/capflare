// Opt-in live integration check. This file is excluded from the installer.
const { app, shell } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync } = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')

app.setPath('userData', mkdtempSync(path.join(app.getPath('temp'), 'capflare-check-')))
const opened = []
const record = async url => opened.push(url)
shell.openExternal = record
assert.equal(shell.openExternal, record)

async function check(contents) {
  const run = source => contents.executeJavaScript(source)
  assert.equal(contents.getURL().split('#')[0], 'capflare://app/index.html')
  for (let i = 0; i < 60; i++) {
    if (await run('!!document.querySelector("#status.live")')) break
    await wait(250)
  }
  assert.equal(await run('document.getElementById("status").innerText'), 'Live')
  assert.equal(await run('!!document.getElementById("desktop")'), false)
  assert.equal(await run('isSecureContext && !window.require && !!localStorage'), true)
  assert.equal(await run('Notification.permission'), 'granted')
  console.log(await run('document.getElementById("status").title'))

  for (const url of ['https://dexscreener.com/', 'https://dexscreener.com.invalid/',
    'http://jup.ag/', 'https://github.com/whimsyman/another-project']) {
    await run('void window.open(' + JSON.stringify(url) + ')')
  }
  assert.deepEqual(opened, ['https://dexscreener.com/'])
  await run('document.querySelector("[data-nav=watchlist]").click()')
  await wait(200)
  assert.equal(await run('document.querySelector("#page-title").textContent'), 'Watchlist')
}

app.once('browser-window-created', (_, window) => {
  window.hide()
  window.webContents.once('did-finish-load', async () => {
    try {
      await check(window.webContents)
      console.log('Desktop smoke test passed')
      app.exit(0)
    } catch (error) {
      console.error(error)
      app.exit(1)
    }
  })
})
setTimeout(() => {
  console.error('Timed out waiting for the desktop app')
  app.exit(1)
}, 30_000)
require('./main.cjs')
