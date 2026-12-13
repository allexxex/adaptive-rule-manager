import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import { assertRejectedTicket, checkPublished, openTicket } from './publisher.mjs'
import { setTimeout as delay } from 'node:timers/promises'

const fixture = JSON.parse(await readFile(process.argv[2], 'utf8'))
assert.ok(fixture.pipe.startsWith('\\\\.\\pipe\\verge-mihomo-adaptive-local-manager-test-'))
assert.match(fixture.pipe.split('manager-test-')[1],/^[0-9a-f-]{36}$/)
assert.match(fixture.scope,/^[a-f0-9]{64}$/)
assert.ok(Date.parse(fixture.expiresAt) > Date.now())
for (const port of [fixture.mixedPort, fixture.rulePort, fixture.sitePort, fixture.directPort, fixture.tlsPort]) {
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
}
async function destination(host, expected) {
  const connection = net.connect(fixture.mixedPort, '127.0.0.1')
  connection.on('error', () => {})
  connection.setTimeout(7000, () => connection.destroy(new Error('Test request timed out')))
  const id = 'manager-' + randomUUID()
  try {
    await once(connection, 'connect')
    const authority = host + ':' + fixture.directPort
    connection.write('CONNECT ' + authority + ' HTTP/1.1\r\nHost: ' + authority + '\r\n\r\n')
    assert.match((await once(connection,'data'))[0].toString(), /^HTTP\/1\.[01] 200/)
    connection.write(id + '\n')
    assert.equal((await once(connection, 'data'))[0].toString(), expected + ' ' + id + '\n')
  } finally { connection.destroy() }
}
const binary = path.resolve(process.argv[3] || 'build/manager.exe')
const ready = path.resolve('build/test-' + randomUUID() + '.json')
const manager = spawn(binary,['--no-open','--pipe',fixture.pipe,'--ready-file',ready],{windowsHide:true,stdio:'ignore'})
const exited = once(manager,'exit')
try {
  let info
  for (let i=0; i<100 && !info; i++) {
    await delay(100)
    try { info=JSON.parse(await readFile(ready,'utf8')) } catch {}
  }
  assert.equal(info?.pid,manager.pid)
  const {origin,hash,hostname}=new URL(info.url)
  assert.equal(hostname,'127.0.0.1')
  const session = hash.slice(1)
  assert.ok(/^[a-f0-9]{64}$/.test(session), 'Invalid manager session')
  async function api(route, body) {
    const res=await fetch(origin+route,{method:body?'POST':'GET',headers:{'X-Manager-Session':session,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(25000)})
    const data=await res.json().catch(() => { throw new Error('Invalid manager response on ' + route) })
    assert.equal(res.status,200,'Manager rejected ' + route)
    assert.ok(data.error === undefined, 'Manager error on ' + route)
    return data
  }
  assert.equal((await fetch(origin+'/api/status')).status,401)
  assert.equal((await fetch(origin+'/api/status',{headers:{Origin:'https://invalid.test','X-Manager-Session':session}})).status,403)
  const status=await api('/api/status')
  assert.equal(status.active,true)
  assert.equal(status.capabilities.protocol,2)
  assert.equal(status.scope,fixture.scope)
  const target=status.history.find(r=>r.domain===fixture.domain && r.port===fixture.tlsPort)
  assert.equal(target?.pid,fixture.pid)
  console.log('PASS private session, explicit fixture pipe and live process identity')
  const rule={domain:'fixture.bridge.test', match:'exact', action:'PROXY',processPath:target.processPath}
  const save=await api('/api/command',{action:'upsert',scope:status.scope,revision:status.revision,rule})
  const exported=await api('/api/export')
  assert.equal(exported.rules.length,status.rules.length+1)
  assert.equal(exported.history,undefined)
  assert.ok(!('publisher' in exported) && !/consoleURL|\/open\/|cva_rule_admin/i.test(JSON.stringify(exported)),
    'Export included publisher access data')
  assert.equal(exported.rules.find(r=>r.domain===rule.domain).processPath,target.processPath)
  const undo=await api('/api/command',{action:'undo',scope:status.scope,revision:save.revision})
  assert.deepEqual(undo.rules,status.rules)
  console.log('PASS save, export without history, undo through desktop bridge')
  const current = () => api('/api/status')
  const ticket = async () => (await current()).publisher?.consoleURL
  const first = await ticket()
  const firstPanel = await openTicket(first, fixture.rulePort, fixture.sitePort)
  const second = await ticket()
  assert.ok(first !== second, 'Manager reused a publisher ticket')
  const publisher = await openTicket(second, fixture.rulePort, fixture.sitePort)
  await firstPanel.api('/api/state')
  console.log('PASS fresh publisher tickets, session continuity and cookie-free replay rejection')
  if (process.env.MANAGER_VERIFY_TICKET_EXPIRY === '1') {
    const unused = await ticket()
    assert.ok(unused !== first && unused !== second, 'No fresh ticket for expiry check')
    await delay(61000)
    await assertRejectedTicket(unused, fixture.rulePort)
    await openTicket(await ticket(), fixture.rulePort, fixture.sitePort)
    await publisher.api('/api/state')
    console.log('PASS unused ticket expires after 60 seconds, refresh and existing session work')
  }
  const host = 'shared.bridge.test'
  const port = fixture.directPort
  const localOnlyDomains = ['private-process.manager.test','private-suffix.manager.test',
    'private-allports.manager.test','private-time.manager.test','192.0.2.77']
  async function edit(action, fields = {}) {
    const before = await current()
    assert.equal(before.scope, fixture.scope)
    return api('/api/command', { action, scope: fixture.scope, revision: before.revision, ...fields })
  }
  async function checkShared(label, expected) {
    const after = await current()
    const match = after.rules.find(r => r.domain === host && r.port === port)
    assert.equal(match?.action, expected)
    if (expected) assert.equal(match.publication, 'shared')
    const panel = await publisher.api('/api/state')
    const manual = panel.rules.find(r => r.host === host && r.port === port && r.kind === 'manual')
    assert.equal(manual?.path, expected)
    assert.equal(after.publisher.bound, fixture.scope)
    if (expected) {
      const exitName = expected === 'DIRECT' ? 'DIRECT' : 'chosen'
      await destination(host, exitName)
      const observed = (await current()).history.find(r => r.domain === host && r.port === port && r.pid === process.pid)
      assert.equal(observed?.chosen, exitName)
    }
    const { files, result } = await publisher.publish(fixture.scope)
    checkPublished(files, host, port, expected, localOnlyDomains)
    const synced = await current()
    assert.equal(synced.publisher.version, result.version)
    assert.ok(result.version > 0)
    console.log('PASS desktop edit, local publisher and downloaded rule sets:', label, result.version)
    return match
  }
  const shared = { domain: host, match: 'exact', port, expiresAt: 0, processPath: '', action: 'PROXY' }
  await edit('upsert', { rule: shared })
  const saved = await checkShared('saved PROXY', 'PROXY')
  await edit('upsert', { rule: { ...shared, id: saved.id, action: 'DIRECT' } })
  await checkShared('updated DIRECT', 'DIRECT')
  await edit('undo')
  await checkShared('undo restores PROXY', 'PROXY')
  const before = await current()
  await publisher.api('/api/action', { action: 'rule', scope: fixture.scope, host, port, path: 'DIRECT' })
  const raw = await fetch(origin + '/api/command', { method: 'POST', headers: {
    'X-Manager-Session': session, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ action: 'delete', scope: fixture.scope, revision: before.revision, id: saved.id }) })
  assert.equal((await raw.json()).error, 'revision-conflict')
  await checkShared('publisher edit survives stale manager deletion', 'DIRECT')
  await edit('delete', { id: saved.id })
  await checkShared('manual-only candidate removed', undefined)
  await edit('undo')
  await checkShared('undo restores deleted DIRECT', 'DIRECT')
  await edit('delete', { id: saved.id })
  await destination(host, 'DIRECT')
  const restored = (await current()).history.find(r => r.domain === host && r.port === port && r.pid === process.pid)
  assert.ok(restored && !String(restored.decision).startsWith('manual'))
  console.log('PASS deletion restores automatic routing for the next request')
  const {probe}=await api('/api/command',{action:'probe',scope:status.scope,domain:target.domain,port:target.port,includeDirect:true})
  assert.equal(probe.direct.successes,3)
  assert.equal(probe.proxy.successes,3)
  console.log('PASS local dual TLS handshake medians (ms)',probe.direct.medianMs,probe.proxy.medianMs)
  await api('/api/shutdown',{})
  const result=await Promise.race([exited,delay(3000,null,{ref:false})])
  assert.equal(result?.[0],0)
  console.log('PASS tray quit and clean exit')
} finally {
  if(manager.exitCode==null && !manager.signalCode) manager.kill()
}
