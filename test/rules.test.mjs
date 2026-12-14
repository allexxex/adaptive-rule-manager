import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const context = vm.createContext({ URL });
vm.runInContext(await readFile(new URL('../web/rules.js', import.meta.url), 'utf8'), context);
const policy = context.RulePolicy;

test('server confirmations use fixed Beijing time to whole seconds, including day and year rollovers', () => {
  const publisher = { bound: 'scope', local: false, syncUserId: '0123456789AB', version: 3 };
  for (const [syncedAt, expected] of [
    ['2026-12-14T02:20:30.999Z', '2026-12-14 10:20:30 UTC+8'],
    ['2026-12-31T16:00:00Z', '2027-01-01 00:00:00 UTC+8'],
    ['2024-02-29T17:00:00.123456789Z', '2024-03-01 01:00:00 UTC+8'],
    ['2026-05-01T07:00:00+00:00', '2026-05-01 15:00:00 UTC+8'],
  ]) {
    const sync = policy.publisherSync({ ...publisher, syncedAt }, 'scope');
    assert.equal(sync.id, publisher.syncUserId);
    assert.equal(sync.time, expected);
  }
});

test('publisher display rejects orphan times, wrong IDs and invalid or ambiguous dates', () => {
  const publisher = { bound: 'scope', local: false, syncUserId: '0123456789AB', syncedAt: '2026-01-01T00:00:00Z' };
  for (const syncUserId of [undefined, null, '', 123456789012, '0123456789ab', '0123456789AB ', '0123456789AG',
    '0123456789AB1234', ['0123456789AB'], '<script>']) {
    assert.equal(policy.publisherSync({ ...publisher, syncUserId }, 'scope'), null);
  }
  for (const syncedAt of ['2026-02-29T12:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01T00:00:00',
    '2026-01-01T00:00:00+08:00', '2026-01-01', '0001-01-01T00:00:00Z', 'not-a-date', 1234, {}]) {
    const result = policy.publisherSync({ ...publisher, syncedAt }, 'scope');
    assert.equal(result.time, '');
    assert.equal(result.status, '同步时间未知');
  }
  for (const patch of [{ local: true }, { bound: '' }, { bound: 'other' }]) {
    assert.equal(policy.publisherSync({ ...publisher, ...patch }, 'scope'), null);
  }
});

test('new rules without an explicit lifetime remain permanent', () => {
  for (const value of [undefined, null, '', '0']) assert.equal(policy.expiresAt(value, 999, 1000), 0);
  assert.equal(policy.expiresAt('keep', 123456, 1000), 123456);
  assert.equal(policy.expiresAt('86400', 0, 1700000000000), 1700086400);
  assert.throws(() => policy.expiresAt('NaN'));
});

test('publication previews never flatten process, suffix, expiry, or all-port rules', () => {
  const rule = { domain: 'example.test', match: 'exact', port: 443, processPath: '', expiresAt: 0 };
  assert.equal(policy.sharedCandidate(rule), true);
  for (const patch of [{ port: 0 }, { match: 'suffix' }, { processPath: 'C:\\app.exe' },
    { expiresAt: 1 }, { domain: '127.0.0.1' }, { domain: '::1' }, { domain: '' }]) {
    assert.equal(policy.sharedCandidate({ ...rule, ...patch }), false);
  }
  assert.equal(policy.publicationLabel({ publication: 'shared' }), '订阅候选 · TCP');
  assert.equal(policy.publicationLabel({}), '仅本机');
});

test('a preview never advertises a malformed hostname, invalid port, or literal address', () => {
  const shared = (domain, port = 443) => policy.sharedCandidate({ domain, match: 'exact', port });
  for (const domain of ['localhost', '[::1]', '127.0.0.1.', '127。0。0。1', '0x7f000001', 'a..test', 'example.test/path',
    'example.test:443', '*.example.test', 'a@b.test', 'example.test?query', 'two words', 'a'.repeat(64) + '.test']) {
    assert.equal(shared(domain), false, domain);
  }
  for (const port of [-1, 65536, 4.5, NaN]) assert.equal(shared('example.test', port), false);
  assert.ok(shared('Example.Test.'));
  assert.ok(shared('示例.测试'));
});

test('shared rules affect only adaptive TCP, fixed routes remain authoritative', () => {
  const row = { domain: 'example.test', port: 443, network: 'tcp', processPath: 'C:/App.exe' };
  const shared = { publication: 'shared', domain: row.domain, port: row.port, match: 'exact' };
  const local = { publication: 'local', domain: row.domain, match: 'suffix', processPath: 'c:\\app.exe' };
  const udp = { ...row, network: 'UDP' };
  assert.equal(policy.matching(row, [shared]).length, 1);
  assert.equal(policy.matching(udp, [shared]).length, 0);
  assert.equal(policy.matching(udp, [local, shared]).length, 0);
  assert.equal(policy.matching(row, [shared, local])[0], shared);
  assert.equal(policy.matching(row, [local])[0], local);
  assert.equal(policy.matching({ ...row, domain: 'foo.openai.com' }, [{ ...local, domain: 'com' }]).length, 0);
  assert.match(policy.editConflict({ ...shared, domain: 'chatgpt.com' }, row), /保护/);
  assert.equal(policy.matching({ ...row, decision: 'fixed-rule' }, [shared, local]).length, 0);
  assert.equal(policy.matching({ ...row, domain: 'badexample.test' }, [local]).length, 0);
  assert.equal(policy.matching(row, [{ ...local, expiresAt: 1 }], 1001).length, 0);
  assert.match(policy.editConflict(shared, udp), /UDP/);
  assert.match(policy.editConflict(shared, row, local), /发布范围/);
  assert.match(policy.editConflict(local, null, shared), /发布范围/);
  assert.match(policy.editConflict(local, udp), /UDP/);
});

test('publisher panel only opens the local callback at the expected route', () => {
  const token = 'a'.repeat(64);
  const valid = 'http://127.0.0.1:32123/open/' + token;
  assert.equal(policy.consoleURL(valid), valid);
  for (const value of [valid + '?other', valid + '#fragment', valid.replace('127.0.0.1','localhost'),
    valid.replace('127.0.0.1', 'name@127.0.0.1'), valid.replace('32123', '65536'), valid.replace('http:', 'https:'),
    valid.replace('open/', 'go/../open/'), valid.replace('127.0.0.1', '127.1'), valid.slice(0, -1), null]) {
    assert.equal(policy.consoleURL(value), '');
  }
});

test('embedded page declares all referenced controls and initializes in dependency order', async () => {
  const source = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  const controls = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(controls).size, controls.length);
  for (const [, id] of source.matchAll(/\$\("([^"]+)"\)/g)) assert.ok(controls.includes(id), id);
  assert.match(html, /session\.js[\s\S]+rules\.js[\s\S]+app\.js/);
  assert.match(html, /id="rule-expiry"><option value="0">永久/);
});
