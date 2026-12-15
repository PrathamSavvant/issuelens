import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import type { Run } from '../server/contracts.ts';
import { createApp, settings } from '../server/http.ts';

const endpoint = 'https://api.groq.com/openai/v1/chat/completions';
const sample = { GROQ_API_KEY: 'test-key', ENABLE_GITHUB_WRITES: 'false' };

test('Groq sample AI streams #101 through tools, review and brief without exposing the key', async t => {
  const app = createApp({ db: ':memory:', ...settings(sample) });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(app.close);
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const root = 'http://127.0.0.1:' + address.port;
  const local = globalThis.fetch;
  const actions: [string, object][] = [
    ['read_issue', { issue: 101 }],
    ['search_issues', { query: 'first 100 rows orders' }],
    ['read_pull', { pull: 58 }],
    ['check_release', { pull: 58, tag: 'v2.6.0' }],
    ['submit_triage', { verdict: 'regression', sources: ['issue:101', 'issue:41', 'pr:58', 'compare:58:v2.6.0'],
      summary: 'The export stops at 100 rows even after the fix shipped.', comment: 'Can you share the export settings?' }],
    ['review_proposal', { supported: true, note: 'The release includes the fix.' }],
    ['developer_brief', { priority: 'High', impact: 'The export omits orders.', fileIds: [1],
      checklist: ['Export the 350 orders.', 'Compare the number of rows with the dashboard.'] }],
  ];
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, endpoint);
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-key');
    const body = JSON.parse(String(init.body));
    assert.equal(body.model, 'openai/gpt-oss-120b');
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.tool_choice, 'required');
    assert.equal(body.parallel_tool_calls, false);
    assert.equal(body.tools[0].function.strict, undefined);
    if (!attempts++) return new Response(null, { status: 429, headers: { 'retry-after': '0' } });
    const [name, args] = actions.shift()!;
    assert.ok(body.tools.some((tool: { function: { name: string } }) => tool.function.name === name));
    return Response.json({ choices: [{ message: { tool_calls: [{ type: 'function', id: 'c' + attempts,
      function: { name, arguments: JSON.stringify(args) } }] } }], usage: { total_tokens: 42 } });
  });
  const config = await local(root + '/api/config');
  const headers = { Cookie: config.headers.get('set-cookie')!.split(';')[0], 'Content-Type': 'application/json' };
  const info = await config.json();
  assert.equal(info.liveAI, true);
  assert.equal(info.githubWrites, false);
  assert.ok(!JSON.stringify(info).includes(sample.GROQ_API_KEY));
  const start = await local(root + '/api/runs', { method: 'POST', headers, body: JSON.stringify({ issue: 101, mode: 'sample_ai' }) });
  assert.equal(start.status, 202);
  const stream = await local(root + '/api/runs/' + (await start.json()).id + '/events', { headers });
  const data = await stream.text();
  assert.ok(!data.includes(sample.GROQ_API_KEY));
  const runs = data.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)) as Run);
  assert.ok(runs.some(run => run.status === 'running'));
  const final = runs.at(-1)!;
  assert.equal(final.status, 'review', JSON.stringify(final));
  assert.equal(final.proposal?.verdict, 'regression');
  assert.equal(final.proposal?.brief?.priority, 'High');
  assert.equal(attempts, 8);
});

test('Groq handles exhausted quotas and rejected credentials without echoing upstream errors', async t => {
  const model = settings({ ...sample, GROQ_MODEL: 'custom' }).model!;
  let count = 0;
  const mock = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).model, 'custom');
    return new Response('sensitive details', { status: count++ ? 401 : 429, headers: { 'retry-after': '3600' } });
  });
  for (const status of [429, 401]) {
    await assert.rejects(model.next([], 101, new AbortController().signal),
      (e: Error) => e.message.includes(String(status)) && !e.message.includes('sensitive'));
  }
  assert.equal(mock.mock.callCount(), 2);
});

test('OpenAI takes precedence and never receives the Groq key', async t => {
  assert.equal(settings({ GROQ_API_KEY: '  ' }).model, undefined);
  const model = settings({ ...sample, OPENAI_API_KEY: 'other' }).model!;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer other');
    assert.equal(JSON.parse(String(init.body)).tools[0].function.strict, true);
    return Response.json({ choices: [{ message: { tool_calls: [] } }] });
  });
  await model.next([], 101, new AbortController().signal);
});
