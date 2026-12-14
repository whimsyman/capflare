const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const { mkdtemp, rm } = require('node:fs/promises')
const { createDiscord } = require('./discord.cjs')

const url = 'https://discord.com/api/webhooks/' + '1'.repeat(18) + '/' + 'z'.repeat(64)
const alert = {
  symbol: '@everyone <@123> example.org', chain: 'solana', address: 'A'.repeat(44),
  reason: '[link](https://example.org) @here', score: 91, stage: 'Accelerating', cap: 45000
}

async function fixture(t, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'capflare-discord-'))
  const file = path.join(dir, 'discord.bin')
  t.after(() => rm(dir, { recursive: true, force: true }))
  const posts = []
  let clock = 100
  // Fake storage only in these isolated tests. smoke.cjs checks real safeStorage.
  const discord = createDiscord({ file, now: () => clock, storage: {
    getSelectedStorageBackend: () => 'gnome_libsecret',
    isAsyncEncryptionAvailable: async () => options.available !== false,
    encryptStringAsync: async s => Buffer.from(s.split('').reverse().join('')),
    decryptStringAsync: async b => ({ result: b.toString().split('').reverse().join('') })
  }, post: async (target, init) => {
    posts.push({ target, init })
    if (options.fail) throw new Error(target)
    return options.response?.() || new Response(null, { status: 204 })
  } })
  return { ...discord, posts, advance: ms => { clock += ms } }
}

test('only exact Discord endpoints can be stored and success never returns the URL', async t => {
  const api = await fixture(t)
  for (const bad of [url.replace('https:', 'http:'), url.replace('.com/', '.com.invalid/'),
    url.replace('discord.com', 'user@discord.com'), url + '?redirect=foo', url + '#test', url + '/', null]) {
    assert.equal(await api.save(bad), false)
  }
  assert.equal(await api.configured(), false)
  assert.equal(await api.save(url), true)
  assert.equal(await api.configured(), true)
  assert.equal(await api.save(''), true)
  assert.equal(await api.configured(), false)
  assert.equal(await api.send([alert]), false)
  assert.equal(api.posts.length, 0)
})

test('no plaintext fallback and no credential-bearing transport errors reach IPC', async t => {
  assert.equal(await (await fixture(t, { available: false })).save(url), false)
  const api = await fixture(t, { fail: true })
  await api.save(url)
  assert.equal(await api.send([alert]), false)
})

test('limits posts, disallows redirects and disables mentions and untrusted links', async t => {
  const api = await fixture(t)
  await api.save(url)
  assert.equal(await api.send([{ ...alert, address: '../bad' }]), false)
  assert.equal(await api.send(new Array(80).fill(alert)), true)
  assert.equal(await api.send([alert]), false)
  assert.equal(api.posts.length, 1)
  const { target, init } = api.posts[0]
  assert.equal(target, url + '?wait=true')
  assert.equal(init.redirect, 'error')
  assert.equal(init.method, 'POST')
  const body = JSON.parse(init.body)
  assert.deepEqual(body.allowed_mentions, { parse: [] })
  assert.ok(body.content.length <= 2000)
  assert.doesNotMatch(body.content, /@|example\.org/)
  assert.match(body.content, /dexscreener\.com\/solana/)
})

test('respects Discord retry-after responses', async t => {
  const api = await fixture(t, { response: () => Response.json({ retry_after: 92 }, { status: 429 }) })
  await api.save(url)
  assert.equal(await api.send([alert]), false)
  api.advance(80_000)
  assert.equal(await api.send([alert]), false)
  assert.equal(api.posts.length, 1)
  api.advance(13_000)
  await api.send([alert])
  assert.equal(api.posts.length, 2)
})
