import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../server/http.ts';
import { analyzeReport, answerQuestion } from '../server/assistant.ts';
import { OpenAIModel, OllamaModel, replayModel } from '../server/model.ts';
import type { Model } from '../server/model.ts';
import type { Exchange, Run } from '../server/contracts.ts';

const report = { title: 'Invoice error', body: 'On v3.1.0 I clicked Download PDF. It shows a blank page. I expected a 12-item PDF.', live: false };
const analysis = { needsInfo: false, summary: 'The invoice PDF preview is blank.', priority: 'Medium',
  impact: 'The reporter cannot download the invoice.', comment: 'Which browser did you use?',
  checklist: ['Open an invoice on v3.1.0.', 'Download the file and verify all 12 items appear.'] };
const signal = () => new AbortController().signal;

async function setup(model?: Model) {
  const app = createApp({ db: ':memory:', model });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const cookie = (await fetch(origin + '/api/config')).headers.get('set-cookie')!.split(';')[0];
  function post(path: string, payload: unknown, session = cookie) {
    return fetch(origin + '/api/runs' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: session }, body: JSON.stringify(payload) });
  }
  async function result(input: unknown) {
    const start = await post('', input);
    assert.equal(start.status, 202);
    const { id } = await start.json() as Run;
    const events = await fetch(origin + '/api/runs/' + id + '/events', { headers: { Cookie: cookie }, signal: AbortSignal.timeout(6000) });
    const last = (await events.text()).trim().split('\n').at(-1)!;
    return JSON.parse(last.slice(6)) as Run;
  }
  return { post, result, get: async (id: string) => await (await fetch(origin + '/api/runs/' + id, { headers: { Cookie: cookie } })).json() as Run, close: app.close };
}

test('custom reports require valid text and explicit opt-in for a configured model', async t => {
  const api = await setup();
  t.after(api.close);
  for (const data of [{ body: '  ' }, { body: 'x'.repeat(3001) }, { ...report, issue: 102 }, { ...report, live: 'yes' }]) {
    assert.equal((await api.post('', { mode: 'custom', report: data })).status, 400);
  }
  assert.equal((await api.post('', { mode: 'custom', report: { ...report, live: true } })).status, 503);
  assert.equal((await api.post('', { mode: 'github', issue: 5, report })).status, 400);
});

test('local reports never call a configured model, expose GitHub actions, or leak across sessions', async t => {
  let calls = 0;
  const api = await setup({ ...replayModel, async structured() { calls++; throw new Error('Unexpected model call'); } });
  t.after(api.close);
  const run = await api.result({ mode: 'custom', report });
  assert.equal(run.status, 'complete');
  assert.equal(run.proposal?.verdict, 'new_issue');
  assert.deepEqual(run.proposal?.sources, ['report']);
  assert.equal(run.action, null);
  const chat = '/' + run.id + '/chat';
  assert.equal((await api.post('/' + run.id + '/decision', { decision: 'approve', revision: run.proposal!.revision })).status, 409);
  assert.equal((await api.post(chat, { question: 'What version?' }, '')).status, 404);
  for (const question of ['', 'x'.repeat(501)]) assert.equal((await api.post(chat, { question })).status, 400);
  const history = await (await api.post(chat, { question: 'What version?' })).json() as Exchange[];
  assert.equal(history[0].engine, 'local');
  assert.match(history[0].answer, /v3\.1\.0/);
  assert.deepEqual((await api.get(run.id)).chat, history);
  const vague = await api.result({ mode: 'custom', report: { body: 'It is broken.' } });
  assert.equal(vague.proposal?.verdict, 'needs_info');
  assert.ok(vague.proposal?.brief?.checklist.every(q => q.endsWith('?')));
  assert.equal(vague.chat, undefined);
  assert.equal(calls, 0);
});

test('live chat includes recent turns, rejects invented sources and leaves the review intact', async t => {
  const contexts: string[] = [];
  const api = await setup({ ...replayModel, async structured(task, messages) {
    if (task === 'analyze_report') return { value: analysis, tokens: 50 };
    contexts.push(messages.at(-1)!.content!);
    return { value: { answer: 'The PDF should contain 12 items.', sources: [contexts.length === 1 ? 'report' : 'issue:999'] }, tokens: 10 };
  } });
  t.after(api.close);
  const run = await api.result({ mode: 'custom', report: { ...report, live: true } });
  assert.equal(run.proposal?.summary, analysis.summary);
  const path = '/' + run.id + '/chat';
  await api.post(path, { question: 'What was expected?' });
  const chat = await (await api.post(path, { question: 'What is the priority?' })).json() as Exchange[];
  assert.equal(chat[0].engine, 'ai');
  assert.match(contexts[1], /12 items/);
  assert.equal(chat[1].engine, 'fallback');
  assert.deepEqual(chat[1].sources, ['report']);
  assert.deepEqual((await api.get(run.id)).proposal, run.proposal);
});

test('AI failure preserves a useful local analysis, but cancellation propagates', async () => {
  const controller = new AbortController();
  const model: Model = { ...replayModel, async structured() { throw new Error('offline'); } };
  const input = { ...report, live: true };
  const result = await analyzeReport(input, model, signal(), () => {});
  assert.ok(result.fallback);
  assert.match(result.proposal.summary, /observed symptom/);
  controller.abort(new Error('Stopped'));
  await assert.rejects(analyzeReport(input, model, controller.signal, () => {}), /Stopped/);
});

test('both live adapters use structured outputs with no repository tools for report and chat', async t => {
  const tasks = ['analyze_report', 'answer_question', 'analyze_report', 'answer_question'];
  t.mock.method(globalThis, 'fetch', async (url: string | URL, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    const task = tasks.shift();
    const content = JSON.stringify(task === 'analyze_report' ? analysis : { answer: 'The PDF should show 12 items.', sources: ['report'] });
    if (String(url).endsWith('/api/chat')) {
      assert.equal(body.tools, undefined);
      assert.equal(body.format.type, 'object');
      return Response.json({ message: { content } });
    }
    assert.equal(body.tools.length, 1);
    assert.equal(body.tools[0].function.name, task);
    return Response.json({ choices: [{ message: { tool_calls: [{ id: '1', type: 'function', function: { name: task, arguments: content } }] } }] });
  });
  for (const model of [new OpenAIModel('test', 'test'), new OllamaModel('http://localhost:11434', 'test')]) {
    const input = { ...report, live: true };
    const { proposal, fallback } = await analyzeReport(input, model, signal(), () => {});
    assert.equal(fallback, false);
    const run: Run = { mode: 'custom', report: input, proposal, id: 'demo', issue: 0, action: null, events: [], createdAt: '', updatedAt: '', status: 'complete' };
    assert.equal((await answerQuestion(run, 'What is expected?', model, signal())).engine, 'ai');
  }
  assert.equal(tasks.length, 0);
});

test('replay chat links release and file claims to real sources and enforces the discussion limit', async t => {
  const api = await setup();
  t.after(api.close);
  const run = await api.result({ mode: 'replay', issue: 101 });
  const path = '/' + run.id + '/chat';
  await api.post(path, { question: 'Did the fix ship?' });
  const history = await (await api.post(path, { question: 'Which file?' })).json() as Exchange[];
  assert.deepEqual(history[0].sources, ['compare:58:v2.6.0']);
  assert.deepEqual(history[1].sources, ['pr:58']);
  for (let i = 2; i < 20; i++) assert.equal((await api.post(path, { question: 'Why?' })).status, 200);
  assert.equal((await api.post(path, { question: 'Why?' })).status, 429);
  assert.equal((await api.get(run.id)).status, 'review');
});
