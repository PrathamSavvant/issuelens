import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createApp } from '../server/http.ts';
import { connectTools } from '../server/mcp.ts';
import { investigate } from '../server/investigate.ts';
import { prepareBrief } from '../server/brief.ts';
import { sampleIssues, samplePull } from '../server/fixtures.ts';
import { OllamaModel, OpenAIModel, replayModel } from '../server/model.ts';
import { GitHubRepository, sampleRepository } from '../server/repository.ts';
import type { Run, Timeline } from '../server/contracts.ts';
import type { Model } from '../server/model.ts';

const immediateReplay: Model = { ...replayModel };

test('SDK MCP tools round-trip structured data and validate arguments', async () => {
  const tools = await connectTools(sampleRepository);
  try {
    const issue = await tools.call('read_issue', { issue: 101 });
    assert.ok(!Array.isArray(issue) && issue.id === 'issue:101');
    await assert.rejects(tools.call('read_issue', { issue: '101' }));
    await assert.rejects(tools.call('check_release', { pull: 58, tag: 'unknown/path' }));
    const sources = await tools.call('search_issues', { query: 'first 100 rows orders' });
    assert.ok(Array.isArray(sources) && sources.some(item => item.id === 'issue:41'));
  } finally { await tools.close(); }
});

test('replay outcomes distinguish a regression from the earlier fault and missing details', async () => {
  const expected = [[101, 'regression'], [102, 'duplicate'], [103, 'needs_info']] as const;
  const results = await Promise.all(expected.map(async ([issue, verdict]) => {
    const trace: Omit<Timeline, 'at'>[] = [];
    const proposal = await investigate({ issue, model: immediateReplay, repository: sampleRepository,
      replay: true, signal: new AbortController().signal, emit: item => { trace.push(item); } });
    assert.equal(proposal.verdict, verdict);
    assert.ok(proposal.brief);
    assert.equal(proposal.brief.priority, issue === 101 ? 'High' : issue === 102 ? 'Medium' : 'Unknown');
    assert.deepEqual(proposal.brief.files.map(file => file.path), issue === 103 ? [] : samplePull.files);
    assert.equal(proposal.brief.checklist.every(line => line.endsWith('?')), issue === 103);
    assert.ok(proposal.evidence.some(item => item.id === `issue:${issue}`));
    assert.ok(trace.some(item => item.kind === 'review'));
    return trace.filter(item => item.kind === 'tool').length;
  }));
  assert.deepEqual(results, [5, 5, 1]);
});

test('brief uses cited paths in ranked order and drops invalid or repeated IDs', () => {
  const request = prepareBrief(101, {
    label: 'triage: new issue', verdict: 'new_issue', revision: 'v1', summary: 'Incomplete CSV export.',
    sources: ['issue:101', 'pr:58'], evidence: [sampleIssues[0], samplePull], comment: 'Thanks for reporting.',
  });
  const value = { priority: 'High', impact: 'The export misses orders.', checklist: ['Open the orders report.', 'Compare the CSV with the report.'] };
  assert.deepEqual(request.parse({ ...value, fileIds: [2, 97, 2] }).files, [{ path: samplePull.files[1], pull: 58 }]);
  assert.throws(() => request.parse({ ...value, fileIds: [1], label: 'override' }));
  assert.throws(() => request.parse({ ...value, fileIds: [], impact: 'Visit https://example.com' }));
});

test('both provider adapters request structured briefs without action tools', async t => {
  const { messages, schema, parse } = prepareBrief(103, {
    label: 'triage: needs information', verdict: 'needs_info', revision: 'v1', summary: 'Missing details.',
    sources: ['issue:103'], evidence: [sampleIssues[2]], comment: 'Which dashboard card?',
  });
  const content = JSON.stringify({ priority: 'High', impact: 'The dashboard symptom is unclear.',
    checklist: ['Which card fails?', 'What do you see?'], fileIds: [1] });
  const mock = t.mock.method(globalThis, 'fetch', async (url: string | URL, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (String(url).endsWith('/api/chat')) {
      assert.equal(body.tools, undefined);
      assert.equal(body.format.type, 'object');
      return Response.json({ message: { content }, eval_count: 15, prompt_eval_count: 5 });
    }
    assert.deepEqual(body.tools.map((tool: { function: { name: string } }) => tool.function.name), ['developer_brief']);
    return Response.json({ choices: [{ message: { tool_calls: [{ id: '1', type: 'function',
      function: { name: 'developer_brief', arguments: content } }] } }], usage: { total_tokens: 20 } });
  });
  for (const model of [new OpenAIModel('test', 'test'), new OllamaModel('http://localhost:11434', 'test')]) {
    const result = await model.brief(messages, schema, new AbortController().signal);
    assert.equal(result.tokens, 20);
    assert.equal(parse(result.value).priority, 'Unknown');
    assert.deepEqual(parse(result.value).files, []);
  }
  assert.equal(mock.mock.callCount(), 2);
});

test('invalid and unavailable briefs preserve the reviewed proposal', async () => {
  for (const brief of [async () => ({ value: {}, tokens: 5 }), async () => { throw new Error('timeout'); }]) {
    const trace: string[] = [];
    const proposal = await investigate({ issue: 103, repository: sampleRepository, model: { ...replayModel, brief },
      signal: new AbortController().signal, replay: false, emit: item => trace.push(item.title) });
    assert.equal(proposal.verdict, 'needs_info');
    assert.equal(proposal.brief, undefined);
    assert.ok(trace.includes('Developer brief unavailable'));
  }
});

test('a stop during brief generation still cancels the run', async () => {
  const controller = new AbortController();
  const model: Model = { ...replayModel, async brief() {
    controller.abort(new Error('Stopped by reviewer'));
    throw new Error('provider aborted');
  } };
  await assert.rejects(investigate({ issue: 103, repository: sampleRepository, model, signal: controller.signal,
    replay: false, emit: () => {} }), /Stopped by reviewer/);
});

test('evidence review can send a draft back and accept a corrected decision', async () => {
  const turns = [
    { name: 'read_issue', args: { issue: 101 } },
    { name: 'submit_triage', args: { verdict: 'new_issue', summary: 'The report appears actionable with a specific symptom.', sources: ['issue:101'], comment: 'Thanks for reporting the export issue.' } },
    { name: 'submit_triage', args: { verdict: 'needs_info', summary: 'The report needs a build number to narrow the investigation.', sources: ['issue:101'], comment: 'Which build did you use to export the report?' } },
  ];
  let step = 0;
  const model: Model = {
    async next() { const item = turns[step++]; return { calls: [{ id: `turn-${step}`, type: 'function', function: { name: item.name, arguments: JSON.stringify(item.args) } }], tokens: 10 }; },
    async review(candidate) { return { review: { supported: candidate.verdict === 'needs_info', note: 'The selected issue needs the affected page and version.' }, tokens: 10 }; },
  };
  const proposal = await investigate({ issue: 101, model, repository: sampleRepository, replay: false, signal: new AbortController().signal, emit: () => {} });
  assert.equal(proposal.verdict, 'needs_info');
  assert.equal(step, 3);
});

test('conflicting duplicate wording is corrected before the independent review', async () => {
  const turns = [
    ['read_issue', { issue: 102 }], ['read_issue', { issue: 41 }], ['read_pull', { pull: 58 }],
    ['check_release', { pull: 58, tag: 'v2.3.0' }],
    ['submit_triage', { verdict: 'duplicate', summary: 'The missing fix indicates a regression.',
      sources: ['issue:102', 'issue:41', 'pr:58', 'compare:58:v2.3.0'], comment: 'This duplicate is a regression.' }],
  ] as const;
  let index = 0;
  const model: Model = {
    async next() {
      const [name, args] = turns[index++];
      return { calls: [{ id: String(index), type: 'function', function: { name, arguments: JSON.stringify(args) } }], tokens: 0 };
    },
    async review(candidate) {
      assert.doesNotMatch(candidate.summary + candidate.comment, /regression/i);
      assert.match(candidate.comment, /#41/);
      return { review: { supported: true, note: 'The prior issue matches.' }, tokens: 0 };
    },
  };
  const result = await investigate({ issue: 102, repository: sampleRepository, model, replay: false,
    signal: new AbortController().signal, emit: () => {} });
  assert.equal(result.verdict, 'duplicate');
  assert.equal(result.sources.length, 4);
});

test('a release comparison for a similarly named tag cannot justify a regression', async () => {
  const actualVersion = { ...sampleRepository, async issue(number: number) {
    const issue = await sampleRepository.issue(number);
    return number === 101 ? { ...issue, body: issue.body.replace('v2.6.0', 'v2.6.01') } : issue;
  } };
  let step = 0;
  const moves = [
    ['read_issue', { issue: 101 }], ['read_issue', { issue: 41 }], ['read_pull', { pull: 58 }], ['check_release', { pull: 58, tag: 'v2.6.0' }],
    ['submit_triage', { verdict: 'regression', summary: 'The earlier fix is present in the supplied tag.', sources: ['issue:101', 'issue:41', 'pr:58', 'compare:58:v2.6.0'], comment: 'Please confirm the version you used for the export.' }],
    ['submit_triage', { verdict: 'needs_info', summary: 'The supplied comparison used a different tag than the report.', sources: ['issue:101', 'compare:58:v2.6.0'], comment: 'Is v2.6.01 the exact version printed in the app?' }],
  ] as const;
  const model: Model = {
    ...replayModel,
    async next() { const [name, args] = moves[step++]; return { calls: [{ id: `step-${step}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }], tokens: 0 }; },
  };
  const trace: Omit<Timeline, 'at'>[] = [];
  const proposal = await investigate({ issue: 101, model, repository: actualVersion, replay: false, signal: new AbortController().signal, emit: item => trace.push(item) });
  assert.equal(proposal.verdict, 'needs_info');
  assert.ok(trace.some(item => item.kind === 'error' && item.detail.includes('exact reported version')));
});

test('HTTP app streams a self-contained review, rejects stale approval and isolates sessions', async () => {
  const app = createApp({ db: ':memory:' });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const root = `http://127.0.0.1:${address.port}`;
  try {
    const config = await fetch(`${root}/api/config`);
    const cookie = config.headers.get('set-cookie')?.split(';')[0] ?? '';
    const post = (path: string, input: unknown) => fetch(root + path, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const started = await post('/api/runs', { issue: 103, mode: 'replay' });
    assert.equal(started.status, 202);
    const initial = await started.json() as Run;
    const path = `/api/runs/${initial.id}`;
    assert.equal((await fetch(root + path)).status, 404);
    const stream = await fetch(root + path + '/events', { headers: { Cookie: cookie } });
    assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/);
    const snapshots = (await stream.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)) as Run);
    assert.ok(snapshots.some(run => run.status === 'running'));
    const final = snapshots.at(-1)!;
    assert.equal(final.status, 'review');
    assert.equal(final.action, null);
    assert.ok(final.proposal);
    assert.equal(final.proposal.brief?.priority, 'Unknown');
    assert.deepEqual((await (await fetch(root + path, { headers: { Cookie: cookie } })).json() as Run).proposal?.brief, final.proposal.brief);
    const wrong = await post(path + '/decision', { revision: 'd83388d4-31ac-4cf3-8b89-b67c1771ad1a', decision: 'approve' });
    assert.equal(wrong.status, 409);
    const reply = await post(path + '/decision', { revision: final.proposal.revision, decision: 'approve' });
    assert.equal(reply.status, 200);
    assert.equal((await reply.json() as Run).action?.label, 'triage: needs information');
    const repeated = await post(path + '/decision', { revision: final.proposal.revision, decision: 'approve' });
    assert.equal(repeated.status, 409);

    const newResponse = await post('/api/runs', { issue: 102, mode: 'replay' });
    const newRun = await newResponse.json() as Run;
    const stop = await post(`/api/runs/${newRun.id}/stop`, {});
    assert.equal((await stop.json() as Run).status, 'cancelled');
  } finally { await app.close(); }
});

test('GitHub writes target only the configured repository and skip an existing label', async () => {
  const calls: { url: string; method: string | undefined; body: unknown }[] = [];
  let alreadyApplied = false;
  const mock: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body });
    if (init?.method === 'POST') { alreadyApplied = true; return Response.json([{ name: 'triage: duplicate' }]); }
    return Response.json({ number: 9, state: 'open', title: 'Test issue', body: 'Normal test issue', html_url: 'https://github.com/demo-owner/review/issues/9', labels: alreadyApplied ? ['triage: duplicate'] : [] });
  };
  const repository = new GitHubRepository('demo-owner/review', 'fake-test-token', mock);
  const first = await repository.applyLabel(9, 'triage: duplicate');
  await repository.applyLabel(9, 'triage: duplicate');
  assert.equal(first.url, 'https://github.com/demo-owner/review/issues/9');
  const writes = calls.filter(call => call.method === 'POST');
  assert.deepEqual(writes, [{ url: 'https://api.github.com/repos/demo-owner/review/issues/9/labels', method: 'POST', body: JSON.stringify({ labels: ['triage: duplicate'] }) }]);
});
