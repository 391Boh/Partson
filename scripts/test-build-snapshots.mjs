import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { prepareSnapshotBuild } from './build-site.mjs';
const root = mkdtempSync(path.join(tmpdir(), 'partson-build-inputs-'));
assert.throws(() => prepareSnapshotBuild({ root }), /sync:catalog/);
const compiled = prepareSnapshotBuild({ root, compileOnly: true });
assert.equal(compiled.env.ONEC_BUILD_SNAPSHOT_ONLY, '1');
assert(readFileSync(path.join(root, 'app/generated/group-preview-manifest.ts'), 'utf8').includes('export default'));
const directory = path.join(root, '.cache/build-inputs');
writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ version: 1, snapshots: 2, endpoints: ['getprod', 'getauto'] }));
assert.equal(prepareSnapshotBuild({ root }).env.ONEC_BUILD_SNAPSHOT_ONLY, '1');
process.env.ONEC_BUILD_SNAPSHOT_DIR = directory;
process.env.ONEC_RECORD_BUILD_SNAPSHOTS = '1';
const snapshotBundle = await build({ entryPoints: ['app/api/_lib/oneC-build-snapshots.js'], bundle: true, write: false, platform: 'node', format: 'esm' });
const snapshots = await import('data:text/javascript;base64,' + Buffer.from(snapshotBundle.outputFiles[0].text).toString('base64'));
const saved = { status: 200, contentType: 'application/json', text: '{"items":[1]}' };
snapshots.recordBuildSnapshot('getprod', 'POST:getprod:{}', saved);
assert.deepEqual(snapshots.readBuildSnapshot('getprod', 'POST:getprod:{}'), saved);
assert.equal(snapshots.readBuildSnapshot('getprod', 'different'), null);
snapshots.recordBuildSnapshot('create', 'POST:create:{}', saved);
assert.equal(snapshots.readBuildSnapshot('create', 'POST:create:{}'), null, 'Mutating endpoints never become build inputs');
process.env.ONEC_BUILD_SNAPSHOT_ONLY = '1';
delete process.env.ONEC_BUILD_LIVE_FALLBACK;
delete process.env.ONEC_AUTH_HEADER;
const client = await build({ entryPoints: ['app/api/_lib/oneC.js'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { oneCRequest } = await import('data:text/javascript;base64,' + Buffer.from(client.outputFiles[0].text).toString('base64'));
assert.equal((await oneCRequest('getprod', { method: 'POST', body: {} })).text, saved.text, 'Build reads prepared input without credentials or a live connection');
assert.equal((await oneCRequest('getauto', { method: 'POST', body: {} })).status, 503, 'Missing input fails fast instead of calling 1C');
assert.equal((await oneCRequest('getprod', { method: 'POST', body: { Реалізація: 1 } })).status, 503, 'Build can never mutate stock');
const live = createServer((req, res) => {
  res.writeHead(req.url === '/getinfo' ? 403 : 200, { 'Content-Type': 'application/json' });
  res.end(saved.text);
});
await new Promise(resolve => live.listen(0, '127.0.0.1', resolve));
try {
  const log = path.join(directory, 'missing-test.jsonl');
  writeFileSync(log, '');
  process.env.ONEC_BUILD_MISSING_LOG = log;
  process.env.ONEC_BUILD_LIVE_FALLBACK = '1';
  process.env.ONEC_BASE_URL = 'http://127.0.0.1:' + live.address().port;
  process.env.ONEC_AUTH_HEADER = 'test';
  const lookup = { method: 'POST', body: {} };
  assert.equal((await oneCRequest('getdata', lookup)).status, 200);
  assert.equal(readFileSync(log, 'utf8'), '', 'Successful live reads do not block releases');
  assert.equal(snapshots.readBuildSnapshot('getdata', 'POST:getdata:{}').text, saved.text);
  const denied = await Promise.all([oneCRequest('getinfo', lookup), oneCRequest('getinfo', lookup)]);
  assert.deepEqual(denied.map(result => result.status), [403, 403]);
  assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')), { endpoint: 'getinfo', key: 'POST:getinfo:{}' },
    'A failed shared live read reaches the release gate even if page generation continues');
  assert.equal(snapshots.readBuildSnapshot('getinfo', 'POST:getinfo:{}'), null);
} finally {
  live.close();
}
console.log('PASS explicit snapshot preparation, private recording, cache keys, offline reads, missing inputs and stock-write prevention');
