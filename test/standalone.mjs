// Black-box checks of the real Windows manager with a synthetic protocol-2
// peer. No real companion discovery, traffic tests, or subscription service.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const binary = path.resolve(process.argv[2] || 'build/manager.exe')
const version = (await readFile('VERSION', 'utf8')).trim()
const cli = spawnSync(binary, ['--version'], { windowsHide: true, encoding: 'utf8', timeout: 8000 })
assert.equal(cli.status, 0)
assert.equal(cli.stdout.trim(), 'Adaptive Rule Manager ' + version)
await mkdir('build', { recursive: true })
const pipe = '\\\\.\\pipe\\verge-mihomo-adaptive-local-manager-test-' + randomUUID()
const ready = path.resolve('build/test-' + randomUUID() + '.json')
const scope = 'a'.repeat(64)
const demo = {
  active: true, scope, node: 'fixture', revision: 37, canUndo: false,
  capabilities: { protocol: 2, publisher: true },
  publisher: { bound: scope, enabled: false, status: '仅本机模拟', uploadMinutes: 5, pullMinutes: 60,
    consoleURL: 'http://127.0.0.1:19999/open/' + 'e'.repeat(64) },
  rules: [
    { id: 'shared:sample.test:443', publication: 'shared', domain: 'sample.test', match: 'exact', port: 443, action: 'PROXY' },
    { id: 'local', publication: 'local-only', domain: 'app.test', match: 'suffix', port: 443, action: 'DIRECT', processPath: 'C:\\Demo\\browser.exe' },
  ],
  history: [
    { domain: 'sample.test', port: 443, network: 'tcp', decision: 'manual-proxy', process: 'browser.exe',
      processPath: 'C:\\Demo\\browser.exe', pid: 713, count: 4, chosen: 'fixture', lastSeen: Math.floor(Date.now() / 1000) },
    { domain: 'sample.test', port: 443, network: 'udp', decision: 'fixed-rule', chosen: 'fixture', count: 1 },
    { domain: 'only-history.test', port: 443, network: 'tcp', decision: 'race', chosen: 'DIRECT', count: 2 },
    { domain: 'published.test', port: 443, network: 'tcp', decision: 'published-rule', chosen: 'DIRECT' },
  ],
}
const commands = []
const peer = http.createServer(async (request, response) => {
  assert.equal(request.url, '/adaptive/manager')
  assert.equal(request.method, 'POST')
  let body = ''
  for await (const chunk of request) body += chunk
  const command = JSON.parse(body)
  if (command.action !== 'status') commands.push(command)
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(demo))
})
peer.listen(pipe)
await once(peer, 'listening')
const child = spawn(binary, ['--no-open', '--pipe', pipe, '--ready-file', ready], { windowsHide: true, stdio: 'ignore' })
const exit = once(child, 'exit')
try {
  let info
  for (let i = 0; i < 100 && !info && child.exitCode == null; i++) {
    await delay(75)
    try { info = JSON.parse(await readFile(ready, 'utf8')) } catch {}
  }
  assert.equal(info?.pid, child.pid)
  const { origin, hash, hostname } = new URL(info.url)
  assert.equal(hostname, '127.0.0.1')
  const headers = { 'X-Manager-Session': hash.slice(1), 'Content-Type': 'application/json' }
  const request = (route, body) => fetch(origin + route, {
    headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  for (const file of ['index.html', 'session.js', 'app.js', 'rules.js', 'style.css', 'manager.png']) {
    const response = await request(file === 'index.html' ? '/' : '/' + file)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const expected = await readFile('web/' + file)
    assert.ok(expected.equals(Buffer.from(await response.arrayBuffer())), 'stale embedded resource: ' + file)
  }
  assert.equal((await fetch(origin + '/api/status')).status, 401)
  assert.equal((await fetch(origin + '/api/status', { headers: { ...headers, Origin: 'https://invalid.test' } })).status, 403)
  assert.equal((await request('/api/command', { action: 'publish' })).status, 400)
  const status = await (await request('/api/status')).json()
  assert.deepEqual(status, demo)
  Object.assign(demo.publisher, { local: false, status: '远程发布', version: 3,
    syncUserId: '0123456789AB', syncedAt: '2026-12-14T02:20:30.123Z' })
  const remote = await (await request('/api/status')).json()
  assert.equal(remote.publisher.syncUserId, demo.publisher.syncUserId)
  assert.equal(remote.publisher.syncedAt, demo.publisher.syncedAt)
  const exported = await (await request('/api/export')).json()
  assert.deepEqual(exported.rules, demo.rules)
  assert.deepEqual(Object.keys(exported).sort(), ['exportedAt', 'node', 'rules', 'scope', 'version'])
  assert.ok(!JSON.stringify(exported).includes('only-history.test'))
  for (const value of ['syncUserId', 'syncedAt', demo.publisher.syncUserId, demo.publisher.syncedAt]) {
    assert.ok(!JSON.stringify(exported).includes(value), 'Export included publisher sync metadata')
  }
  delete demo.publisher.syncedAt
  delete demo.publisher.syncUserId
  const legacy = await (await request('/api/status')).json()
  assert.ok(!('syncedAt' in legacy.publisher) && !('syncUserId' in legacy.publisher))
  assert.equal((await request('/api/command', { action: 'confirm' })).status, 400)
  assert.deepEqual(commands, [])
  console.log('PASS optional protocol-2 sync metadata is read-only, uncached and excluded from export')
  console.log('PASS manager version, embedded UI, local session, protocol 2 and export boundary')
  const edit = { action: 'upsert', scope, revision: 37, rule: {
    domain: 'example.test', match: 'exact', port: 443, processPath: '', expiresAt: 0, action: 'PROXY',
  } }
  assert.equal((await request('/api/command', edit)).status, 200)
  assert.deepEqual(commands, [edit])
  demo.capabilities.protocol = 1
  assert.equal((await request('/api/command', edit)).status, 503)
  assert.equal((await request('/api/status')).status, 503)
  assert.deepEqual(commands, [edit])
  demo.capabilities.protocol = 2
  assert.equal((await request('/api/status')).status, 200)
  assert.deepEqual(commands, [edit])
  console.log('PASS legacy replacement blocked before write, compatible peer restored without replay')
  if (process.argv.includes('--hold')) {
    // For a local UI review only. Share the readiness path, never the session URL.
    demo.publisher = remote.publisher
    console.log('UI readiness', ready)
    await Promise.race([exit, delay(300000, undefined, { ref: false })])
  }
  if (child.exitCode == null) await request('/api/shutdown', {})
  const result = await Promise.race([exit, delay(4000, null, { ref: false })])
  assert.equal(result?.[0], 0)
  console.log('PASS standalone manager and isolated fixture shut down')
} finally {
  if (child.exitCode == null && !child.signalCode) child.kill()
  peer.closeAllConnections()
  peer.close()
}
