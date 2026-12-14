// Opt-in live integration check. This file is excluded from the installer.
const { app, shell } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')

app.setPath('userData', mkdtempSync(path.join(app.getPath('temp'), 'capflare-check-')))
const opened = []
const record = async url => opened.push(url)
shell.openExternal = record
assert.equal(shell.openExternal, record)

// Block the main process's webhook transport. The market scanner still uses
// Chromium's own networking in the sandboxed renderer.
const deliveries = []
globalThis.fetch = async (url, options) => {
  deliveries.push({ url, options })
  return new Response(null, { status: 204 })
}

async function check(contents) {
  const run = source => contents.executeJavaScript(source)
  assert.equal(contents.getURL().split('#')[0], 'capflare://app/index.html')
  const testHook = 'https://discord.com/api/webhooks/' + '0'.repeat(18) + '/' + 'x'.repeat(64)
  assert.equal(await run('window.capflareDiscord.configured()'), false)
  assert.equal(await run('window.capflareDiscord.save(' + JSON.stringify(testHook) + ')'), true)
  assert.equal(await run('window.capflareDiscord.configured()'), true)
  const file = readFileSync(path.join(app.getPath('userData'), 'discord.bin'))
  assert.equal(file.includes(testHook), false)
  assert.equal(await run('JSON.stringify(localStorage).includes("discord.com/api/webhooks")'), false)
  const event = { chain: 'solana', address: 'W'.repeat(44), score: 75, stage: 'Accelerating', symbol: 'DEMO' }
  assert.equal(await run('window.capflareDiscord.send(' + JSON.stringify([event]) + ')'), true)
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].options.redirect, 'error')
  assert.equal(await run("window.capflareDiscord.save('')"), true)
  assert.equal(await run('window.capflareDiscord.configured()'), false)
  console.log('Encrypted Discord settings and simulated delivery passed')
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
