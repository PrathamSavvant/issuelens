import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/http.ts';
import type { Run, TestPlan } from '../server/contracts.ts';
import { generatePlan } from '../server/test-plan.ts';
import { confidence, summarize } from '../server/insights.ts';
import { replayModel } from '../server/model.ts';
import { sampleIssues, samplePull } from '../server/fixtures.ts';
import { sampleRepository } from '../server/repository.ts';
import { markdownReport } from '../src/report.ts';
import { createStore } from '../server/store.ts';

const at = '2026-11-08T12:00:00Z';
const now = Date.parse(at);
const signal = new AbortController().signal;
async function example(issue = 101): Promise<Run> {
  const release = await sampleRepository.release(58, issue === 101 ? 'v2.6.0' : 'v2.3.0');
  const evidence = [sampleIssues.find(i => i.number === issue)!, sampleIssues[3], samplePull, release];
  return { id: 'run-' + issue, issue, mode: 'replay', status: 'review', createdAt: at, updatedAt: at,
    action: null, events: [], proposal: { revision: 'revision', verdict: issue === 101 ? 'regression' : 'duplicate',
      summary: 'The export ends at 100 rows.', label: 'triage', comment: 'Review the reported steps.',
      sources: evidence.map(e => e.id), evidence } };
}

test('evidence confidence requires a cited earlier issue, merged PR and a matching positive release check', async () => {
  const run = await example();
  assert.equal(confidence(run)?.level, 'Strong');
  assert.equal(confidence(await example(102))?.level, 'Moderate');
  const p = run.proposal!;
  const pr = p.evidence[2];
  if ('mergeSha' in pr) p.evidence[2] = { ...pr, mergeSha: null };
  assert.equal(confidence(run)?.level, 'Moderate');
  p.evidence[2] = samplePull;
  const comparison = p.evidence[3];
  if ('tag' in comparison) p.evidence[3] = { ...comparison, tag: 'v2.6.01' };
  assert.equal(confidence(run)?.level, 'Moderate');
  p.sources = ['issue:101'];
  assert.equal(confidence(run)?.level, 'Limited');
  p.verdict = 'needs_info';
  assert.equal(confidence(run)?.level, 'Limited');
  assert.equal(confidence({ ...run, proposal: null }), null);
});

test('analytics groups reports, excludes old dates and deduplicates reports referencing an earlier issue', async () => {
  const one = await example(), two = await example(102);
  const list: Run[] = [one, one, two, { ...two, mode: 'github', repository: 'Owner/Project' },
    { ...one, mode: 'github', repository: 'Owner/Other' }, { ...one, mode: 'custom', issue: 0, proposal: null, status: 'failed' },
    { ...one, createdAt: '2026-11-01T23:59:59Z' }];
  const groups = summarize(list, now);
  assert.equal(groups.length, 4);
  assert.deepEqual(groups[0].days.map(d => d.count), [0,0,0,0,0,0,3]);
  assert.deepEqual(groups[0].recurring[0].issues, [101, 102]);
  assert.equal(groups[0].verdicts.regression, 2);
  assert.equal(groups[1].recurring.length, 0);
  assert.equal(groups[3].failed, 1);
  assert.equal(summarize([one, one], now)[0].recurring.length, 0);
});

test('analytics is session scoped and covers more than the 20-item history list', () => {
  const store = createStore(':memory:');
  try {
    for (let i = 0; i < 22; i++) store.create('a', 101, 'replay');
    store.create('b', 0, 'custom', { title: 'Private', body: 'Something happened', live: false });
    assert.equal(store.analytics('a')[0].runs, 22);
    assert.equal(store.analytics('a').length, 1);
    assert.deepEqual(store.analytics('other'), []);
  } finally { store.close(); }
});

test('AI cases require valid citations and a primary source, with no actions or execution', async () => {
  const run = await example();
  run.mode = 'sample_ai';
  const cases = [
    { title: 'Full download', given: '350 orders', when: 'Download CSV', then: 'All 350 orders are present', source: 'issue:101' },
    { title: 'Boundary check', given: '101 orders', when: 'Download CSV', then: 'Includes row 101', source: 'pr:58' },
  ];
  const model = { ...replayModel, async structured(task: string) {
    assert.equal(task, 'generate_tests');
    return { value: { cases }, tokens: 12 };
  } };
  const plan = await generatePlan(run, model, signal);
  assert.equal(plan.engine, 'ai');
  assert.equal(run.action, null);
  assert.match(markdownReport({ ...run, testPlan: plan }), /AI-generated · Not run/);
  cases[0].source = 'issue:666';
  await assert.rejects(generatePlan(run, model, signal));
  cases[0].source = 'pr:58';
  await assert.rejects(generatePlan(run, model, signal));
  cases[0].source = 'issue:101';
  cases[1].title = cases[0].title;
  await assert.rejects(generatePlan(run, model, signal));
  await assert.rejects(generatePlan(run, undefined, signal));
});

test('demo and local plans never call the model and vague reports cannot generate tests', async () => {
  const run = await example();
  const model = { ...replayModel, async structured() { throw new Error('Unexpected AI call'); } };
  const plan = await generatePlan(run, model, signal);
  assert.equal(plan.engine, 'sample');
  assert.ok(plan.cases.every(c => run.proposal?.sources.includes(c.source)));
  run.mode = 'github';
  run.localChecks = true;
  assert.equal((await generatePlan(run, model, signal)).engine, 'local');
  run.proposal!.verdict = 'needs_info';
  await assert.rejects(generatePlan(run, model, signal));
});

test('saved plans survive refresh, appear in analytics and cannot be overwritten or accessed across sessions', async t => {
  const app = createApp({ db: ':memory:' });
  t.after(app.close);
  app.server.listen(0,'127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port + '/api';
  const cookie = (await fetch(url + '/config')).headers.get('set-cookie')!.split(';')[0];
  const call = (path: string, body?: unknown, session = cookie) => fetch(url + path, {
    headers: { Cookie: session, 'Content-Type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const result = await call('/runs', { mode: 'custom', report: { body: 'In v1.2 I clicked export. A blank page appeared. Expected a PDF.' } });
  const path = '/runs/' + (await result.json()).id;
  await (await call(path + '/events')).text();
  const tests = path + '/tests';
  assert.equal((await call(tests, {}, '')).status, 404);
  assert.equal((await call(tests, { prompt: 'test' })).status, 400);
  const plan = await (await call(tests, {})).json() as TestPlan;
  assert.equal(plan.engine, 'local');
  assert.equal(plan.cases[0].source, 'report');
  assert.deepEqual(await (await call(tests, {})).json(), plan);
  assert.deepEqual((await (await call(path)).json()).testPlan, plan);
  assert.equal((await (await call('/analytics')).json())[0].testCases, 2);
  assert.deepEqual(await (await call('/analytics', undefined, '')).json(), []);
});
