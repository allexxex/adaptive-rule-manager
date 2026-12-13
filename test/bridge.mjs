import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const fixture = JSON.parse(await readFile(process.argv[2], 'utf8'))
assert.match(fixture.pipe,/adaptive-local-manager-test-/)
assert.equal(fixture.scope,'a'.repeat(64))
const binary = path.resolve(process.argv[3] || 'build/manager.exe')
const ready = path.resolve('build/test-' + randomUUID() + '.json')
const manager = spawn(binary,['--no-open','--ready-file',ready],{windowsHide:true,stdio:'ignore'})
const exited = once(manager,'exit')
try {
  let info
  for (let i=0; i<100 && !info; i++) {
    await delay(100)
    try { info=JSON.parse(await readFile(ready,'utf8')) } catch {}
  }
  assert.equal(info?.pid,manager.pid)
  const {origin,hash}=new URL(info.url)
  const session = hash.slice(1)
  assert.match(session,/^[a-f0-9]{64}$/)
  async function api(route, body) {
    const res=await fetch(origin+route,{method:body?'POST':'GET',headers:{'X-Manager-Session':session,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})
    const data=await res.json()
    assert.equal(res.status,200,data.error)
    assert.equal(data.error,undefined)
    return data
  }
  assert.equal((await fetch(origin+'/api/status')).status,401)
  assert.equal((await fetch(origin+'/api/status',{headers:{Origin:'https://invalid.test','X-Manager-Session':session}})).status,403)
  const status=await api('/api/status')
  assert.equal(status.active,true)
  assert.equal(status.scope,fixture.scope)
  const target=status.history.find(r=>r.domain===fixture.domain && r.port===fixture.tlsPort)
  assert.equal(target?.pid,fixture.pid)
  console.log('PASS private session, pipe auto-discovery and live process identity')
  const rule={domain:'fixture.bridge.test', match:'exact', action:'PROXY',processPath:target.processPath}
  const save=await api('/api/command',{action:'upsert',scope:status.scope,revision:status.revision,rule})
  const exported=await api('/api/export')
  assert.equal(exported.rules.length,status.rules.length+1)
  assert.equal(exported.history,undefined)
  assert.equal(exported.rules.find(r=>r.domain===rule.domain).processPath,target.processPath)
  const undo=await api('/api/command',{action:'undo',scope:status.scope,revision:save.revision})
  assert.deepEqual(undo.rules,status.rules)
  console.log('PASS save, export without history, undo through desktop bridge')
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
