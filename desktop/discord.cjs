const { readFile, writeFile, rename, rm } = require('node:fs/promises')
const { randomUUID } = require('node:crypto')

const valid = value => typeof value === 'string' &&
  /^https:\/\/discord\.com\/api\/webhooks\/[0-9]{16,20}\/[a-zA-Z0-9_-]{40,160}$/.test(value)
const plain = (text, limit) => typeof text === 'string'
  ? text.slice(0, limit).replace(/[^\p{L}\p{N} $%+()\-]/gu, ' ').replace(/ +/g, ' ').trim()
  : ''

// Format data locally so untrusted token names cannot supply messages, links,
// Markdown, mentions or extra webhook parameters.
function message(events) {
  if (!Array.isArray(events) || !events.length) return null
  const blocks = []
  for (const event of events.slice(0, 5)) {
    if (!event || typeof event.address !== 'string' || !/^[\w-]{12,128}$/.test(event.address) ||
        typeof event.chain !== 'string' || !/^[a-z0-9-]{1,32}$/.test(event.chain)) continue
    const score = Number(event.score)
    if (!Number.isFinite(score) || score < 0 || score > 100) continue
    const name = plain(event.symbol, 28) || event.address.slice(0, 10)
    const stage = plain(event.stage, 24) || 'Signal'
    const cap = Number(event.cap)
    const amount = Number.isFinite(cap) && cap > 0 && cap < 1e16
      ? ' · $' + Math.round(cap).toLocaleString('en-US') + ' cap' : ''
    const title = '**' + name + '** · ' + stage + ' · ' + Math.round(score) + '/100' + amount
    const reason = plain(event.reason, 90)
    const link = '<https://dexscreener.com/' + event.chain + '/' + event.address + '>'
    const block = [title, reason, link].filter(Boolean).join('\n')
    if (blocks.join('\n\n').length + block.length > 1840) break
    blocks.push(block)
  }
  if (!blocks.length) return null
  if (events.length > blocks.length) blocks.push('See the remaining alerts in Capflare.')
  return {
    content: '**Capflare alerts**\n\n' + blocks.join('\n\n'),
    allowed_mentions: { parse: [] }, flags: 4
  }
}

function createDiscord({ storage, file, post = fetch, now = Date.now }) {
  let resume = 0
  let sending = false
  let writing = false
  let invalid = false

  async function available() {
    if (process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text') return false
    return storage.isAsyncEncryptionAvailable()
  }

  async function save(url) {
    if (writing || (url !== '' && !valid(url))) return false
    writing = true
    const temporary = file + '.' + randomUUID()
    try {
      if (url === '') {
        await rm(file, { force: true })
      } else {
        if (!await available()) return false
        const encrypted = await storage.encryptStringAsync(url)
        await writeFile(temporary, encrypted, { flag: 'wx', mode: 0o600 })
        await rename(temporary, file)
      }
      invalid = false
      return true
    } catch {
      await rm(temporary, { force: true }).catch(() => {})
      return false
    } finally {
      writing = false
    }
  }

  async function secret() {
    if (invalid || writing) return null
    try {
      const encrypted = await readFile(file)
      if (!await available()) return null
      const { result } = await storage.decryptStringAsync(encrypted)
      return valid(result) ? result : null
    } catch {
      return null
    }
  }

  async function send(events) {
    if (sending || writing || now() < resume) return false
    sending = true
    try {
      const body = message(events)
      if (!body) return false
      const url = await secret()
      if (!url || writing) return false
      // One batched post per alert cycle, never automatically retry failures.
      resume = now() + 15_000
      const response = await post(url + '?wait=true', {
        method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8000)
      })
      if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') {
        const backoff = response.status === 429 ? await response.json().catch(() => ({})) : {}
        const seconds = Math.max(Number(response.headers.get('retry-after')) || 0,
          Number(response.headers.get('x-ratelimit-reset-after')) || 0,
          Number(backoff?.retry_after) || 0)
        resume = Math.max(resume, now() + seconds * 1000)
      }
      if ([401, 403, 404].includes(response.status)) invalid = true
      if (!response.bodyUsed) await response.body?.cancel()
      return response.ok
    } catch {
      // Network failures may include a credential-bearing URL. Do not log or
      // forward them to the renderer, even in development.
      return false
    } finally {
      sending = false
    }
  }
  return { configured: async () => Boolean(await secret()), save, send }
}

module.exports = { createDiscord }
