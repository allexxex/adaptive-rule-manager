// Only the two loopback ports allocated by the isolated test are allowed.
// Do not include session cookies, capability URLs or response bodies in failures.
import assert from 'node:assert/strict'

const local = (value, port) => {
  const url = new URL(value)
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
  assert.ok(url.origin === 'http://127.0.0.1:' + port && !url.username && !url.password,
    'Refusing to leave isolated publisher')
  return url
}

export async function openPublisher(address, rulePort, sitePort) {
  const entry = local(address, rulePort)
  assert.ok(/^\/open\/[a-f0-9]{64}$/.test(entry.pathname) && !entry.search && !entry.hash)
  const opened = await fetch(entry, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
  assert.equal(opened.status, 303)
  const cookie = opened.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie, 'Test publisher did not return a local session')

  const api = async (route, body) => {
    const response = await fetch(entry.origin + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', 'X-Bridge': '1', Cookie: cookie },
      body: body ? JSON.stringify(body) : undefined,
    })
    assert.equal(response.status, 200, 'Test publisher rejected ' + route)
    const data = await response.json()
    assert.ok(!data.error, 'Test publisher returned an error for ' + route)
    return data
  }
  const state = await api('/api/state')
  assert.ok(state.local && !state.enabled, 'Tests require a fresh, local-only publisher')
  const publish = async scope => {
    const current = await api('/api/state')
    assert.ok(current.local && current.scope === scope && current.bound === scope)
    const result = await api('/api/action', { action: 'publish', scope })
    const links = await api('/api/links')
    const files = {}
    for (const name of ['direct', 'proxy', 'shadow']) {
      const response = await fetch(local(links[name], sitePort), { redirect: 'error', signal: AbortSignal.timeout(5000) })
      assert.equal(response.status, 200, 'Local artifact ' + name)
      files[name] = await response.text()
    }
    return { result, files }
  }
  return { api, publish }
}

export function checkPublished(files, domain, port, expected, excluded = []) {
  const rule = 'AND,((NETWORK,TCP),(DOMAIN,' + domain + '),(DST-PORT,' + port + '))'
  const shadowRule = rule.replace('NETWORK,TCP', 'PROTOCOL,TCP') + ',' + expected
  const lines = (name) => files[name].split(/\r?\n/)
    .map(line => line.trim().replace(/^-\s+/, '').replace(/^['"]|['"]$/g, ''))
    .filter(line => line.split(/[,()]/).includes(domain))
    .filter(line => !line.includes('(DST-PORT,') || line.includes('(DST-PORT,' + port + ')'))
  assert.deepEqual(lines('direct'), expected === 'DIRECT' ? [rule] : [])
  assert.deepEqual(lines('proxy'), expected === 'PROXY' ? [rule] : [])
  assert.deepEqual(lines('shadow'), expected ? [shadowRule] : [])
  for (const contents of Object.values(files)) {
    for (const value of excluded) assert.ok(!contents.includes(value), 'A local-only field was published')
    assert.doesNotMatch(contents, /processPath|[a-z]:\\|node\.exe|\bpid\b/i)
  }
}
