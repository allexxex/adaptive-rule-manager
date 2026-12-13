// Application logic test, without a browser. The controls and the response
// data are local test doubles. The scripts and event handlers are unmodified.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { setImmediate } from 'node:timers/promises'
import { checkPublished } from './publisher.mjs'

class Control {
  events = {}
  dataset = {}
  style = {}
  classList = { add() {}, remove() {}, toggle() {} }
  value = ''
  textContent = ''
  children = []
  addEventListener(name, fn) { this.events[name] = fn }
  dispatch(name) { return this.events[name]({ preventDefault() {}, target: this }) }
  setAttribute(key, value) { this[key] = value }
  append(...items) { this.children.push(...items) }
  replaceChildren(...items) { this.children = items }
  add(item) { this.append(item) }
  reset() {}
  focus() {}
  showModal() { this.open = true }
  close() { this.open = false }
  querySelector() { return new Control() }
  getBoundingClientRect() { return { top: 10 } }
}

async function start() {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8')
  const controls = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(m => [m[1], new Control()]))
  const get = id => controls.get(id)
  const choice = new Control()
  choice.value = 'PROXY'
  const document = {
    getElementById: get, createElement: () => new Control(), createDocumentFragment: () => new Control(),
    createTextNode: textContent => ({ textContent }), querySelectorAll: () => [],
    querySelector: value => value.startsWith('input') ? choice : new Control(),
    addEventListener() {}, visibilityState: 'visible',
  }
  const state = {
    active: true, node: 'example', scope: 'a'.repeat(64), revision: 9, rules: [], history: [],
    publisher: { bound: 'a'.repeat(64), status: '手动发布', local: true, version: 1, rules: [] },
  }
  const commands = []
  const context = vm.createContext({
    document, window: { innerWidth: 1300 }, Option: Control, URL, AbortSignal, managerSession: 'fixture',
    clearTimeout() {}, setTimeout() {}, setInterval() {}, clearInterval() {},
    async fetch(path, options) {
      if (path === '/api/command') {
        const command = JSON.parse(options.body)
        commands.push(command)
        state.revision++
        state.rules = [{ id: 'saved', ...command.rule, publication: command.rule.processPath ? 'local-only' : 'shared' }]
      }
      return { ok: true, json: async () => structuredClone(state) }
    },
  })
  for (const file of ['rules.js', 'app.js']) {
    const source = await readFile(new URL('../web/' + file, import.meta.url), 'utf8')
    vm.runInContext(source, context, { filename: file })
  }
  await setImmediate()
  return { get, state, commands, choice, app: context }
}

test('real form handlers preview, serialize permanent and per-program rules, and guard changes', async () => {
  const { get, state, commands, choice, app } = await start()
  const target = { domain: 'sample.test', port: 443, network: 'tcp', processPath: 'C:\\example.exe' }
  app.openRule(null, target)
  assert.equal(get('rule-expiry').value, '0')
  assert.match(get('rule-publication').textContent, /订阅候选/)
  assert.equal(get('save-rule').disabled, false)
  await get('rule-form').dispatch('submit')
  assert.equal(commands.length, 1)
  assert.deepEqual(commands[0].rule, { domain: target.domain, port: 443, match: 'exact', action: 'PROXY', expiresAt: 0, processPath: '' })
  app.openRule(state.rules[0])
  assert.ok(get('rule-domain').readOnly && get('rule-port').readOnly)
  get('rule-expiry').value = '3600'
  await get('rule-form').dispatch('input')
  assert.equal(get('save-rule').disabled, true)
  await get('rule-form').dispatch('submit')
  assert.equal(commands.length, 1)
  get('rule-dialog').close()
  app.openRule(null, target)
  get('rule-program').value = 'current'
  await get('rule-form').dispatch('change')
  assert.match(get('rule-publication').textContent, /仅本机/)
  choice.value = 'DIRECT'
  await get('rule-form').dispatch('submit')
  assert.equal(commands[1].rule.processPath, target.processPath)
  assert.equal(commands[1].rule.action, 'DIRECT')
  assert.equal(commands[1].revision, 10)
  assert.ok(!get('rule-dialog').open)
})

test('draft survives a new revision, scope changes and an unbound publisher block stale saves', async () => {
  const { get, app, state, commands } = await start()
  app.openRule(null, { domain: 'sample.test', port: 443 })
  state.revision++
  await app.refresh()
  assert.equal(get('save-rule').disabled, true)
  assert.equal(get('reload-rule').hidden, false)
  await get('reload-rule').dispatch('click')
  assert.equal(get('rule-domain').value, 'sample.test')
  assert.equal(get('save-rule').disabled, false)
  state.publisher.bound = ''
  await app.refresh()
  assert.match(get('rule-publication').textContent, /绑定/)
  assert.equal(get('save-rule').disabled, true)
  state.scope = state.publisher.bound = 'b'.repeat(64)
  await app.refresh()
  await get('rule-form').dispatch('submit')
  assert.equal(commands.length, 0)
  assert.match(get('rule-publication').textContent, /切换/)
})

const testEntry = digit => 'http://127.0.0.1:12345/open/' + digit.repeat(64)

async function publisherWindow() {
  const { app, state, get } = await start()
  const tabs = []
  app.window.open = (href, target) => {
    assert.ok(href === 'about:blank' && target === '_blank')
    const tab = {
      opener: app.window, closed: false, cleared: false,
      sessionStorage: { removeItem(key) { tab.cleared = key === 'manager' } },
      location: { href, replace(url) { tab.destination = url } },
      close() { tab.closed = true },
    }
    tabs.push(tab)
    return tab
  }
  state.publisher.consoleURL = testEntry('a')
  await app.refresh()
  assert.ok(vm.runInContext('!("consoleURL" in ui.data.publisher)', app))
  return { app, state, get, tabs, button: get('publisher-button') }
}

test('publisher clicks request fresh tickets, stay locked during a poll and allow an old portable URL', async () => {
  const { app, state, tabs, button } = await publisherWindow()
  const original = app.fetch
  const gate = Promise.withResolvers()
  app.fetch = async (route, options) => {
    assert.ok(route === '/api/status' && options.method === 'GET' && options.cache === 'no-store')
    assert.ok(options.credentials === 'omit' && options.headers['X-Manager-Session'] === 'fixture')
    assert.ok(tabs.length === 1 && tabs[0].opener === null && tabs[0].cleared)
    await gate.promise
    return original(route, options)
  }
  const first = button.dispatch('click')
  assert.equal(button.disabled, true)
  await button.dispatch('click')
  app.fetch = original
  await app.refresh()
  assert.equal(button.disabled, true)
  assert.equal(tabs.length, 1)
  state.publisher.consoleURL = testEntry('b')
  gate.resolve()
  await first
  assert.ok(tabs[0].destination === testEntry('b') && !button.disabled)
  state.publisher.consoleURL = testEntry('c')
  await button.dispatch('click')
  await button.dispatch('click')
  assert.ok(tabs.length === 3 && tabs.slice(1).every(tab => tab.destination === testEntry('c')))
  assert.ok(vm.runInContext('!("consoleURL" in ui.data.publisher)', app))
})

test('publisher handles suspended or blocked tabs, scope changes and failure without exposing a URL', async () => {
  const { app, state, tabs, get, button } = await publisherWindow()
  const open = app.window.open
  app.window.open = () => null
  await button.dispatch('click')
  assert.match(get('toast').textContent, /拦截/)
  app.window.open = open
  const original = app.fetch
  let now = Date.now()
  app.Date = { now: () => now }
  app.fetch = async (...args) => {
    now += 61000
    return original(...args)
  }
  await button.dispatch('click')
  app.fetch = async () => { throw new Error(testEntry('d')) }
  await button.dispatch('click')
  assert.ok(!get('toast').textContent.includes('/open/'))
  app.fetch = original
  state.publisher.consoleURL = 'https://invalid.test/'
  await button.dispatch('click')
  state.publisher.consoleURL = testEntry('e')
  const scope = state.scope
  state.scope = 'b'.repeat(64)
  await button.dispatch('click')
  assert.ok(tabs.length === 4 && tabs.every(tab => tab.closed && !tab.destination))
  state.scope = scope
  await button.dispatch('click')
  assert.ok(tabs[4].destination === testEntry('e') && !button.disabled)
})

test('publisher validation checks a whole TCP tuple and rejects widened or leaked rules', () => {
  const files = {
    proxy: '  - AND,((NETWORK,TCP),(DOMAIN,sample.test),(DST-PORT,443))',
    direct: '  - AND,((NETWORK,TCP),(DOMAIN,sample.test),(DST-PORT,8443))',
    shadow: 'AND,((PROTOCOL,TCP),(DOMAIN,sample.test),(DST-PORT,443)),PROXY',
  }
  const verify = data => checkPublished(data, 'sample.test', 443, 'PROXY', ['private.test'])
  verify(files)
  assert.throws(() => verify({ ...files, proxy: '  - DOMAIN,sample.test' }))
  assert.throws(() => verify({ ...files, proxy: files.proxy.replace('TCP', 'UDP') }))
  assert.throws(() => verify({ ...files, shadow: files.shadow + '\nDOMAIN,private.test,PROXY' }))
})
