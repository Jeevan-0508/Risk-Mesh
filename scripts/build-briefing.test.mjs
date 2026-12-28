import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBriefing, recordDiff, stableStringify } from './build-briefing.mjs';

test('stableStringify is independent of object insertion order', () => {
  assert.equal(stableStringify({ b: 2, a: 1 }), stableStringify({ a: 1, b: 2 }));
});

test('recordDiff distinguishes new, updated and unchanged records', () => {
  assert.deepEqual(recordDiff({ a: '1', b: '1' }, { a: '2', b: '1', c: '1' }), {
    added: ['c'], updated: ['a'], changed: ['c', 'a'],
  });
});

const empty = { schema_version: '1.2', sourceStates: {} };
const firstTime = '2026-10-04T08:00:00.000Z';
const nextTime = '2026-10-04T08:00:01.000Z';
const fixture = async (def) => ({
  artifacts: Object.fromEntries(def.files.map(file => [file.path, file.path === 'data/signals.json' ? { signals: [{ title: 'Fixture report', link: 'https://example.invalid/report', pub_date: firstTime }] } : file.path.endsWith('.jsonl') || /alerts.json|rings.json/.test(file.path) ? [] : {}])),
  origins: ['github'], urls: def.files.map(file => `https://example.invalid/${def.repo}/${file.path}`), fingerprint: `fixture-${def.id}`
});
const outage = async (def) => { throw new Error('test source unavailable'); };

test('the current seven-source snapshot normalizes provenance and evidence classes', async () => {
  const result = await buildBriefing({ now: firstTime, previous: empty, load: fixture });
  assert.equal(result.payload.sources.length, 7);
  assert.ok(result.payload.sources.every((source) => source.name && source.status));
  const fomo = result.payload.sources.find((source) => source.id === 'fomo');
  const fraud = result.payload.sources.find((source) => source.id === 'fraud-watch');
  const eu = result.payload.sources.find((source) => source.id === 'eu-ai-act-scanner');
  const fomoUpdate = result.payload.updates.find((update) => update.sourceProject === 'FOMO');
  assert.equal(fomo.sourceType, 'REAL_WORLD');
  assert.equal(fraud.sourceType, 'SYNTHETIC');
  assert.equal(eu.sourceType, 'OFFICIAL');
  assert.ok(fomo.trust.includes('repository snapshot'));
  assert.ok(fraud.trust.includes('not real incidents'));
  assert.ok(eu.trust.includes('human review'));
  assert.equal(fomoUpdate.details.records.length, 1);
  assert.equal(fomoUpdate.details.records.length, fomoUpdate.details.recordCount);
  assert.ok(fomoUpdate.details.records.every((record) => record.links.every((item) => item.url)));
});

test('a second build against unchanged source outputs is a no-change operation', async () => {
  const first = await buildBriefing({ now: firstTime, previous: empty, load: fixture });
  const result = await buildBriefing({ now: nextTime, previous: first.state, load: fixture });
  assert.equal(result.changed, false);
  assert.ok(result.payload.updates.every((update) => update.id.endsWith(':briefing')));
});

test('repeated source outage keeps honest state and byte-stable briefing, including last known snapshot', async () => {
  const first = await buildBriefing({now:firstTime,previous:empty,load:fixture});
  const failed = await buildBriefing({now:nextTime,previous:first.state,load:outage});
  assert.equal(failed.changed,true); assert.ok(failed.payload.sources.every(s=>s.status==='UNAVAILABLE'));
  const repeated = await buildBriefing({now:'2026-10-04T08:00:02.000Z',previous:failed.state,load:outage});
  assert.equal(repeated.changed,false); assert.deepEqual(repeated.state,failed.state);
  assert.ok(repeated.payload.updates.filter(u=>u.status==='UNAVAILABLE').every(u=>u.provenance.retrievedAt===firstTime));
});
test('first-ever failure reports no successful snapshot; repeated failure is stable', async () => {
 const failed = await buildBriefing({now:firstTime,previous:empty,load:outage});
 assert.ok(failed.payload.sources.every(s=>s.status==='UNAVAILABLE'&&s.retrievedAt===null&&s.freshness.includes('no successful snapshot')));
 const repeated = await buildBriefing({now:nextTime,previous:failed.state,load:outage});
 assert.equal(repeated.changed,false);assert.deepEqual(repeated.state,failed.state);
});

test('changed error is recorded, successful recovery clears live outage without changing evidence type', async () => {
  const first = await buildBriefing({now:firstTime,previous:empty,load:fixture});
  const failed = await buildBriefing({now:nextTime,previous:first.state,load:outage});
  const newer = await buildBriefing({now:'2026-10-04T08:00:02.000Z',previous:failed.state,load:async()=>{throw new Error('test HTTP 503')}});
  assert.equal(newer.changed,true); assert.equal(newer.payload.updates.filter(u=>u.status==='UNAVAILABLE').length,7);
  assert.ok(newer.payload.updates.filter(u=>u.status==='UNAVAILABLE').every(u=>u.details.lastSuccessfulState.status==='AVAILABLE'));
  const recoveredAt='2026-10-04T08:00:03.000Z';
  const recovered=await buildBriefing({now:recoveredAt,previous:newer.state,load:fixture});
  assert.equal(recovered.changed,true);assert.ok(recovered.payload.sources.every(s=>s.status==='AVAILABLE'&&s.retrievedAt===recoveredAt));
  assert.ok(recovered.payload.updates.every(u=>u.status!=='UNAVAILABLE'));
  assert.deepEqual(recovered.payload.sources.map(s=>s.sourceType),first.payload.sources.map(s=>s.sourceType));
});
