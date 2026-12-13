import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import dgram from 'node:dgram'
import {once} from 'node:events'
import {mkdir, mkdtemp, readFile, stat, writeFile} from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {checkPublished, openPublisher, openTicket} from './publisher.mjs'

const directory = path.dirname(fileURLToPath(import.meta.url))
const app = path.dirname(directory)
assert.ok(process.argv[2], 'Usage: node test/integration.mjs <compatible-core.exe>')
const binary = path.resolve(process.argv[2])
const go = process.env.MANAGER_GO || 'go.exe'
const generated = spawnSync(go,['run',path.join(directory,'cert.go')],{encoding:'utf8',windowsHide:true})
assert.equal(generated.status,0,generated.stderr)
const {cert,key} = JSON.parse(generated.stdout)
await mkdir(path.join(app,'build'),{recursive:true})
const root = await mkdtemp(path.join(app,'build/integration-'))
const pipe = '\\\\.\\pipe\\verge-mihomo-adaptive-local-manager-test-'+randomUUID()
let scope = '', otherScope = '', publisher, rulePort, sitePort
const publisherDirectory = path.join(root,'publisher')
await mkdir(publisherDirectory)
const sockets = new Set(), servers = [], deliveries = [], assertions = []
const counts = {directTLS:0,proxyTLS:0,applicationBytes:0,proxyConnects:0}
let proc, cfg, checkedPortable=false

async function until(label,fn,timeout=10000) {
  const end=Date.now()+timeout
  let last
  do { try { const result=await fn(); if(result)return result } catch(error){last=error} await delay(60) } while(Date.now()<end)
  throw new Error(label+' timed out '+String(last||''))
}
function keep(socket) {
  sockets.add(socket)
  socket.on('error',()=>{})
  socket.on('close',()=>sockets.delete(socket))
  socket.setTimeout(15000,()=>socket.destroy())
}
async function listen(server) {
  servers.push(server)
  server.on('connection',keep)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return server.address().port
}
async function availablePort() {
  const server = net.createServer()
  const port = await listen(server)
  await new Promise(resolve => server.close(resolve))
  return port
}
function payload(socket,route) {
  let buf=''
  socket.on('data',data=>{
    buf+=data.toString()
    if(!buf.includes('\n'))return
    if (!/^manager-[a-f0-9-]+\n$/.test(buf)) {
      socket.destroy()
      return
    }
    deliveries.push({id:buf.trim(),route})
    socket.write(route+' '+buf)
    buf=''
  })
}
function api(endpoint,method='GET',body) {
  return new Promise((resolve,reject)=>{
    const req=http.request({socketPath:pipe,path:endpoint,method,agent:false,headers:{'Content-Type':'application/json'},timeout:18000},res=>{
      let buf=''
      res.on('data',b=>buf+=b)
      res.on('end',()=>{try{resolve({code:res.statusCode,data:buf?JSON.parse(buf):null})}catch{reject(new Error('Invalid JSON from isolated core'))}})
    })
    req.on('timeout',()=>req.destroy(new Error('IPC timeout')))
    req.on('error',reject)
    req.end(body===undefined?undefined:JSON.stringify(body))
  })
}
async function manager(command={action:'status'}) {
  const result=await api('/adaptive/manager','POST',command)
  assert.equal(result.code,200)
  return result.data
}
async function change(action,fields={}) {
  const status=await manager()
  const result=await manager({action,scope:status.scope,revision:status.revision,...fields})
  assert.ok(result.error === undefined, 'Manager rejected ' + action)
  return result
}
async function add(domain,action,fields={}) {
  const status=await change('upsert',{rule:{domain,match:'exact',action,...fields}})
  return status.rules.find(r=>r.domain===domain && r.action===action && r.match===(fields.match||'exact') && (r.processPath||'')===(fields.processPath||'') && (r.port||0)===(fields.port||0))
}
async function apply() {
  const result=await api('/configs','PUT',{payload:JSON.stringify(cfg)})
  assert.equal(result.code,204,'Test configuration rejected')
}
async function start() {
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.toUpperCase().startsWith('CLASH_') && !k.toUpperCase().startsWith('CVA_') && k!=='VERGE_ROUTE_SYNC_KEY'))
  Object.assign(env,{CVA_RULE_DIR:publisherDirectory,CVA_RULE_PORT:String(rulePort),CVA_SITE_PORT:String(sitePort),GOMAXPROCS:'2',GOMEMLIMIT:'512MiB'})
  proc=spawn(binary,['-d',root,'-f','-','-ext-ctl-pipe',pipe],{cwd:root,windowsHide:true,env,stdio:['pipe','ignore','ignore']})
  proc.stdin.end(JSON.stringify(cfg))
  await until('core startup',async()=>{ if(proc.exitCode!==null)throw new Error('Core exited with code '+proc.exitCode);return (await api('/version')).code===200 })
  await apply()
  const ready = await until('manager and publisher startup', async () => {
    const live = await manager()
    return live.active && live.publisher?.consoleURL && live
  })
  publisher = await openTicket(ready.publisher.consoleURL, rulePort, sitePort)
  if (!checkedPortable) {
    // CVA_RULE_DIR also enables the old portable shortcut for this private
    // fixture. It is independent of the one-use ticket issued by protocol 2.
    const shortcut = await readFile(path.join(publisherDirectory,'admin.url'),'utf8')
    const portable = shortcut.match(/^URL=(.+)$/m)?.[1].trim()
    assert.ok(portable && portable !== ready.publisher.consoleURL, 'Invalid portable shortcut')
    await openPublisher(portable, rulePort, sitePort)
    await openPublisher(portable, rulePort, sitePort)
    checkedPortable = true
    console.log('PASS single-use pipe ticket and independent portable shortcut')
  }
  const state = await publisher.api('/api/state')
  if (!state.bound) await publisher.api('/api/action',{action:'bind',scope:(await manager()).scope})
}
async function stop() {
  if(proc && proc.exitCode===null && proc.signalCode===null) { const done=once(proc,'exit');proc.kill();await done }
  proc=null
  for(const s of sockets)s.destroy()
}
function pass(label) { assertions.push(label);console.log('PASS',label) }
async function check(domain,port,route,decision) {
  const socket=net.connect(cfg['mixed-port'],'127.0.0.1')
  socket.on('error',()=>{})
  socket.setTimeout(7000,()=>socket.destroy(new Error('payload timeout')))
  const id='manager-'+randomUUID()
  try {
    await once(socket,'connect')
    const source=socket.localPort
    socket.write('CONNECT '+domain+':'+port+' HTTP/1.1\r\nHost: '+domain+':'+port+'\r\n\r\n')
    assert.match((await once(socket,'data'))[0].toString(),/^HTTP\/1\.[01] 200/)
    socket.write(id+'\n')
    assert.equal((await once(socket,'data'))[0].toString(),route+' '+id+'\n')
    const row=await until('connection metadata',async()=>((await api('/connections')).data.connections||[]).find(r=>Number(r.metadata.sourcePort)===source),3000)
    assert.equal(row.chains[0],route)
    if(decision!==undefined)assert.equal(row.destinationDecision||'',decision)
    assert.deepEqual(deliveries.filter(d=>d.id===id),[{id,route}])
    return row
  } finally {socket.destroy()}
}

async function holdForUI(tlsPort,directPort) {
  if(!process.env.MANAGER_HOLD_FILE)return
  await check('learn.manager.test',directPort,'chosen','manual-proxy')
  await check('child.suffix.manager.test',directPort,'DIRECT','manual-direct')
  const socket=net.connect(cfg['mixed-port'],'127.0.0.1')
  socket.on('error',()=>{})
  await once(socket,'connect')
  socket.write('CONNECT tls.manager.test:'+tlsPort+' HTTP/1.1\r\nHost: tls.manager.test:'+tlsPort+'\r\n\r\n')
  assert.match((await once(socket,'data'))[0].toString(),/^HTTP\/1\.[01] 200/)
  const secure=tls.connect({socket,servername:'tls.manager.test',ca:cert})
  secure.on('error',()=>{})
  await once(secure,'secureConnect')
  secure.destroy()
  const readyFile=path.resolve(process.env.MANAGER_HOLD_FILE)
  const releaseFile=readyFile+'.continue'
  const seconds=Number(process.env.MANAGER_HOLD_SECONDS||480)
  const deadline=Date.now()+seconds*1000
  const info={pid:process.pid,root,pipe,scope,rulePort,sitePort,mixedPort:cfg['mixed-port'],directPort,tlsPort,domain:'tls.manager.test',releaseFile,expiresAt:new Date(deadline).toISOString()}
  await writeFile(readyFile,JSON.stringify(info,null,2))
  console.log('UI FIXTURE READY',readyFile)
  while(Date.now()<deadline) {
    try {await stat(releaseFile);break} catch(error){if(error.code!=='ENOENT')throw error}
    await delay(200)
  }
  console.log('UI FIXTURE RESUMED')
}

const dns=dgram.createSocket('udp4')
dns.on('message',(raw,peer)=>{
  if(peer.address!=='127.0.0.1'||raw.length<17||raw.readUInt16BE(4)!==1)return
  let i=12
  while(i<raw.length&&raw[i]&&raw[i]<=63)i+=raw[i]+1
  if(i+5>raw.length||raw[i]!==0)return
  const question=Buffer.from(raw.subarray(0,i+5))
  question.writeUInt16BE(0x8180,2);question.fill(0,6,12)
  const ipv4=raw.readUInt16BE(i+1)===1
  if(ipv4)question[7]=1
  dns.send(ipv4?Buffer.concat([question,Buffer.from([192,12,0,1,0,1,0,0,0,30,0,4,127,0,0,1])]):question,peer.port,'127.0.0.1')
})
dns.bind(0,'127.0.0.1')
await once(dns,'listening')

try {
  const direct=await listen(net.createServer(s=>payload(s,'DIRECT')))
  const direct2=await listen(net.createServer(s=>payload(s,'DIRECT')))
  const tlsDirect=await listen(tls.createServer({cert,key},s=>{counts.directTLS++;s.on('data',b=>counts.applicationBytes+=b.length)}))
  const tlsProxy=await listen(tls.createServer({cert,key},s=>{counts.proxyTLS++;s.on('data',b=>counts.applicationBytes+=b.length)}))
  const proof=await listen(tls.createServer({cert,key},s=>{counts.proofTLS=(counts.proofTLS||0)+1;s.on('data',b=>counts.applicationBytes+=b.length)}))
  const badTLS=await listen(net.createServer(s=>s.end('not tls\n')))
  const proxy=await listen(net.createServer(s=>{
    let buf=Buffer.alloc(0)
    function accept(b) {
      buf=Buffer.concat([buf,b]);if(!buf.includes('\r\n\r\n'))return
      s.off('data',accept)
      const found=/^CONNECT ([a-zA-Z0-9.-]+):(\d+) HTTP\/1\.[01]/.exec(buf.toString())
      if(!found)return s.destroy()
      counts.proxyConnects++
      const port=Number(found[2])
      setTimeout(()=>{
        if(s.destroyed)return
        const checkForwarding=port===443 && found[1]==='www.gstatic.com'
        if(checkForwarding||port===tlsDirect||port===badTLS) {
          const target=net.connect(checkForwarding?proof:port===tlsDirect?tlsProxy:badTLS,'127.0.0.1');keep(target)
          target.once('connect',()=>{s.write('HTTP/1.1 200 Connection Established\r\n\r\n');s.pipe(target);target.pipe(s)})
          s.on('close',()=>target.destroy())
        } else {s.write('HTTP/1.1 200 Connection Established\r\n\r\n');payload(s,'chosen')}
      },90)
    }
    s.on('data',accept)
  }))
  const reserve=net.createServer()
  const mixed=await listen(reserve)
  await new Promise(resolve=>reserve.close(resolve))
  const controllerReserve=net.createServer()
  const tcpAPI=await listen(controllerReserve)
  await new Promise(resolve=>controllerReserve.close(resolve))
  const resolver='127.0.0.1:'+dns.address().port
  rulePort=await availablePort()
  sitePort=await availablePort()
  cfg={mode:'rule',ipv6:false,'allow-lan':false,'mixed-port':mixed,'log-level':'warning','find-process-mode':'strict',
    'external-controller':'127.0.0.1:'+tcpAPI,'external-controller-pipe':pipe,tun:{enable:false},sniffer:{enable:false},
    dns:{enable:true,ipv6:false,'use-hosts':false,'use-system-hosts':false,'default-nameserver':[resolver],nameserver:[resolver]},
    tls:{'custom-certifactes':[cert]},
    proxies:[{name:'chosen',type:'http',server:'127.0.0.1',port:proxy}],
    'proxy-groups':[{name:'VERGE-ADAPTIVE',type:'fallback','destination-aware':true,'destination-network':'manager-test-a',hidden:true,proxies:['DIRECT','chosen']}],
    rules:['DOMAIN-SUFFIX,fixed.manager.test,chosen','NETWORK,UDP,chosen','NETWORK,UDP,REJECT','MATCH,VERGE-ADAPTIVE']}
  await start()
  let status=await manager()
  scope=status.scope
  assert.match(scope,/^[a-f0-9]{64}$/)
  otherScope=scope==='b'.repeat(64)?'c'.repeat(64):'b'.repeat(64)
  assert.equal(status.capabilities.protocol,2);assert.equal(status.node,'chosen');assert.deepEqual(status.rules,[])
  pass('active source and empty state')
  const exposed=await fetch('http://127.0.0.1:'+tcpAPI+'/adaptive/manager',{method:'POST',body:'{"action":"status"}'})
  assert.equal(exposed.status,404)
  pass('manager API absent from TCP controller')
  const initial=await check('learn.manager.test',direct,'DIRECT','race')
  assert.ok(counts.proofTLS>0,'Adaptive forwarding proof must succeed inside the fixture')
  assert.ok(initial.metadata.processPath.toLowerCase().endsWith('node.exe'),JSON.stringify(initial.metadata))
  assert.equal(initial.metadata.process.toLowerCase(),'node.exe')
  await check('learn.manager.test',direct,'DIRECT','cache')
  status=await manager()
  const learned=status.history.find(r=>r.domain==='learn.manager.test')
  assert.equal(learned.count,2);assert.equal(learned.chosen,'DIRECT');assert.ok(learned.processPath)
  assert.equal(learned.pid,process.pid)
  pass('automatic learning history and real Windows program, path and PID attribution')
  const forced=await add('learn.manager.test','PROXY')
  await check('learn.manager.test',direct,'chosen','manual-proxy')
  await check('learn.manager.test',direct,'chosen','manual-proxy')
  pass('manual proxy overrides learned direct choice')
  await change('delete',{id:forced.id})
  await check('learn.manager.test',direct,'DIRECT','cache')
  await change('undo')
  await check('learn.manager.test',direct,'chosen','manual-proxy')
  pass('restore automatic and undo')
  const fixed=await add('fixed.manager.test','DIRECT',{match:'suffix'})
  await check('child.fixed.manager.test',direct,'chosen','fixed-rule')
  await add('suffix.manager.test','DIRECT',{match:'suffix'})
  await check('child.suffix.manager.test',direct,'DIRECT','manual-direct')
  pass('fixed rules remain authoritative and suffix overrides apply to adaptive MATCH')
  const shared=await add('port.manager.test','PROXY',{port:direct})
  assert.equal(shared.publication,'shared')
  await check('port.manager.test',direct,'chosen','manual-proxy')
  await check('port.manager.test',direct2,'DIRECT')
  await check('notport.manager.test',direct,'DIRECT')
  pass('port and domain boundaries')
  const privateConditions = [
    ['private-process.manager.test', {port:direct,processPath:initial.metadata.processPath}],
    ['private-suffix.manager.test', {port:direct,match:'suffix'}],
    ['private-allports.manager.test', {}],
    ['private-time.manager.test', {port:direct,expiresAt:Math.floor(Date.now()/1000)+3600}],
    ['192.0.2.77', {port:direct}],
  ]
  for(const [domain, fields] of privateConditions) {
    const saved=await add(domain,'PROXY',fields)
    assert.equal(saved?.publication,'local-only')
  }
  const snapshot=await publisher.publish(scope)
  checkPublished(snapshot.files,'port.manager.test',direct,'PROXY',privateConditions.map(([domain])=>domain))
  pass('exact TCP publication preserves host, port and path; five local-only rule kinds excluded')
  await add('process.manager.test','PROXY',{processPath:initial.metadata.processPath.toUpperCase()})
  await check('process.manager.test',direct,'chosen','manual-proxy')
  await add('other-process.manager.test','PROXY',{processPath:'C:\\nonexistent\\different.exe'})
  await check('other-process.manager.test',direct,'DIRECT')
  pass('process path scope and case-insensitive Windows matching')
  const expiresAt=Math.floor(Date.now()/1000)+2
  await add('expiry.manager.test','PROXY',{expiresAt})
  await check('expiry.manager.test',direct,'chosen','manual-proxy')
  await delay(Math.max(0,expiresAt*1000-Date.now()+100))
  await check('expiry.manager.test',direct,'DIRECT')
  pass('expired temporary override restores automatic')
  const before=await manager()
  assert.equal((await manager({action:'delete',scope,revision:before.revision-1,id:fixed.id})).error,'revision-conflict')
  assert.equal((await manager({action:'delete',scope:otherScope,revision:before.revision,id:fixed.id})).error,'scope-changed')
  assert.equal((await manager()).revision,before.revision)
  pass('stale edits rejected without state change')
  cfg.mode='direct';await apply()
  assert.equal((await manager()).active,false)
  await check('learn.manager.test',direct,'DIRECT','')
  cfg.mode='global';await apply()
  assert.equal((await manager()).active,false)
  await api('/proxies/GLOBAL','PUT',{name:'DIRECT'})
  await check('learn.manager.test',direct,'DIRECT','')
  cfg.mode='rule';await apply()
  pass('ordinary direct and global modes ignore overrides')
  cfg['proxy-groups'][0]['destination-network']='manager-test-b';await apply()
  assert.notEqual((await manager()).scope,scope)
  assert.deepEqual((await manager()).rules,[])
  await check('learn.manager.test',direct,'DIRECT')
  cfg['proxy-groups'][0]['destination-network']='manager-test-a';await apply()
  await check('learn.manager.test',direct,'chosen','manual-proxy')
  pass('node scope isolation and restoration')
  const persisted=await manager()
  assert.equal(persisted.historyRetentionHours,72)
  assert.equal(persisted.historyError,undefined)
  await delay(3300)
  const historyFile=path.join(root,'adaptive-connection-history.bin')
  const encrypted=await readFile(historyFile)
  assert.ok(encrypted.length>32)
  assert.ok(!encrypted.includes(Buffer.from('learn.manager.test')))
  assert.ok(!encrypted.includes(Buffer.from(initial.metadata.processPath)))
  await stop();await start()
  const restored=await manager()
  assert.equal(restored.revision,persisted.revision);assert.equal(restored.rules.length,persisted.rules.length)
  assert.ok(restored.history.some(r=>r.domain==='learn.manager.test' && r.processPath && r.count>=1))
  assert.equal(restored.rules.find(r=>r.id===shared.id)?.publication,'shared')
  checkPublished((await publisher.publish(scope)).files,'port.manager.test',direct,'PROXY',privateConditions.map(([domain])=>domain))
  await check('learn.manager.test',direct,'chosen','manual-proxy')
  pass('manual rules and encrypted 72-hour connection history survive restart')
  const cleared=await change('clear-history')
  assert.deepEqual(cleared.history.filter(row=>row.decision!=='published-rule'),[])
  assert.equal(cleared.rules.length,restored.rules.length)
  await stop();await start()
  assert.deepEqual((await manager()).history.filter(row=>row.decision!=='published-rule'),[])
  pass('clear-history persists without deleting manual rules')
  const directBefore=counts.directTLS
  let measured=await manager({action:'probe',scope,domain:'tls.manager.test',port:tlsDirect})
  assert.ok(measured.error === undefined, 'Proxy probe failed')
  assert.equal(measured.probe.direct,undefined);assert.equal(measured.probe.proxy.successes,3)
  assert.equal(counts.directTLS,directBefore)
  pass('proxy-only probe does not dial direct')
  measured=await manager({action:'probe',scope,domain:'tls.manager.test',port:tlsDirect,includeDirect:true})
  assert.ok(measured.error === undefined, 'Dual probe failed')
  for(const name of ['direct','proxy']) {
    const value=measured.probe[name]
    assert.equal(value.total,3);assert.equal(value.successes,3);assert.equal(value.samples.length,3)
    assert.ok(value.medianMs>0);assert.equal(value.medianMs,[...value.samples].map(s=>s.ms).sort((a,b)=>a-b)[1])
  }
  assert.ok(measured.probe.proxy.medianMs>measured.probe.direct.medianMs+50)
  assert.equal(counts.applicationBytes,0)
  pass('dual-path TLS probes, three samples, median and no application payload')
  measured=await manager({action:'probe',scope,domain:'tls.manager.test',port:badTLS,includeDirect:true})
  for(const name of ['direct','proxy']) {
    assert.equal(measured.probe[name].successes,0);assert.equal(measured.probe[name].medianMs,undefined)
    assert.ok(measured.probe[name].samples.every(s=>s.error==='tls-handshake-failed'))
  }
  pass('TLS failure is reported without fabricated latency')
  await holdForUI(tlsDirect,direct)
  await stop()
  const rulesPath=path.join(root,'adaptive-manual-rules.json')
  const original=await readFile(rulesPath,'utf8')
  await writeFile(rulesPath,'{"version":999,"rules":[]}')
  await start()
  assert.equal((await manager()).error,'state-inaccessible')
  const broken=await manager({action:'upsert',scope,revision:0,rule:{domain:'new.manager.test',match:'exact',action:'DIRECT'}})
  assert.equal(broken.error,'state-inaccessible')
  assert.equal(await readFile(rulesPath,'utf8'),'{"version":999,"rules":[]}')
  await stop();await writeFile(rulesPath,original)
  pass('corrupt rules are visible and preserved')
  const result={passed:true,assertions,requests:deliveries.length,counts,core:binary,completedAt:new Date().toISOString()}
  await writeFile(path.join(app,'build/integration-result.json'),JSON.stringify(result,null,2))
  console.log('ALL PASS',assertions.length,'groups,',deliveries.length,'single-delivery requests')
} finally {
  await stop()
  dns.close()
  for(const server of servers)if(server.listening)server.close()
}
