import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/http.ts';
import type { Options } from '../server/http.ts';
import type { Run } from '../server/contracts.ts';
import { GitHubRepository } from '../server/repository.ts';
import { replayModel } from '../server/model.ts';
import { githubTarget, validRepository } from '../server/github-target.ts';
import { markdownReport } from '../src/report.ts';
import { createStore } from '../server/store.ts';

async function serve(settings: Partial<Options> = {}) {
  const app = createApp({ db: ':memory:', ...settings });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  const cookie = (await fetch(base + '/config')).headers.get('set-cookie')!.split(';')[0];
  const request = (path = '', data?: unknown, session = cookie) => fetch(base + '/runs' + path, {
    headers: { Cookie: session, 'Content-Type': 'application/json' },
    ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
  });
  async function finish(input: unknown) {
    const response = await request('', input);
    assert.equal(response.status, 202);
    const { id } = await response.json() as Run;
    const stream = await request('/' + id + '/events');
    return JSON.parse((await stream.text()).trim().split('\n').at(-1)!.slice(6)) as Run;
  }
  return { request, finish, close: app.close };
}

const issue = { number: 103, title: 'Broken dashboard', body: 'The dashboard is broken.', state: 'open',
  labels: [], html_url: 'https://github.com/demo/review/issues/103' };
const input = { mode: 'github', repository: 'demo/review', issue: 103 };

test('GitHub links accept real issue paths and never target another host or pinned repository', () => {
  assert.deepEqual(githubTarget(issue.html_url + '?a=1#comment'), { repository: 'demo/review', issue: 103 });
  assert.deepEqual(githubTarget('#103', 'demo/review'), githubTarget(issue.html_url));
  assert.equal(githubTarget(issue.html_url, 'different/project'), null);
  for (const bad of ['123', 'https://github.com.bad.com/demo/review/issues/1', 'https://github.com/demo/../issues/2',
    issue.html_url + '/labels', issue.html_url.replace('issues', 'pull'), issue.html_url.replace('103', '0'),
    'https://user@github.com/demo/review/issues/1', 'https://github.com/demo/a%2Fb/issues/1']) {
    assert.equal(githubTarget(bad), null, bad);
  }
  for (const name of ['../repo', 'demo/..', 'demo/.', 'demo/repo?admin', 'demo/repo/pulls']) assert.equal(validRepository(name), false);
});

test('public issue checks run anonymously with no model, preserve citations, and isolate history', async t => {
  const api = await serve();
  t.after(api.close);
  const real = globalThis.fetch;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return real(url, init);
    assert.equal(url, 'https://api.github.com/repos/demo/review/issues/103');
    assert.equal(new Headers(init.headers).has('authorization'), false);
    assert.equal(init.method, 'GET');
    calls++;
    return Response.json(issue);
  });
  assert.equal((await api.request('', { ...input, repository: 'demo/..' })).status, 400);
  assert.equal((await api.request('', { ...input, localChecks: false })).status, 503);
  const run = await api.finish(input);
  assert.equal(run.status, 'complete');
  assert.equal(run.writable, false);
  assert.deepEqual(run.proposal?.sources, ['issue:103']);
  assert.equal(run.proposal?.evidence[0].url, issue.html_url);
  assert.equal((await api.request('/' + run.id + '/decision', { decision: 'approve', revision: run.proposal!.revision })).status, 409);
  const chat = await (await api.request('/' + run.id + '/chat', { question: 'What is missing?' })).json();
  assert.equal(chat[0].engine, 'local');
  assert.equal(calls, 1);
  const history = await (await api.request()).json();
  assert.equal(history[0].title, issue.title);
  assert.equal(history[0].repository, input.repository);
  assert.ok(!JSON.stringify(history).includes(issue.body));
  assert.deepEqual(await (await api.request('', undefined, '')).json(), []);
  assert.match(markdownReport(run), /https:\/\/github.com\/demo\/review\/issues\/103/);
});

test('a pinned GitHub investigation reuses the selected issue, validates the model verdict and rejects unrelated URLs', async t => {
  let reads = 0;
  const github = new GitHubRepository('demo/review', 'unit-test', async () => {
    reads++;
    return Response.json(issue);
  });
  const api = await serve({ github, model: replayModel });
  t.after(api.close);
  assert.equal((await api.request('', { ...input, repository: 'other/project' })).status, 403);
  const run = await api.finish({ mode: 'github', issue: 103 });
  assert.equal(run.status, 'review');
  assert.equal(run.proposal?.verdict, 'needs_info');
  assert.equal(reads, 1);
  assert.equal((await api.request('/' + run.id + '/decision', { decision: 'approve', revision: run.proposal!.revision })).status, 403);
});

test('a missing issue fails before calling the model and explains the next step', async t => {
  const github = new GitHubRepository('demo/review', '', async () => new Response('', { status: 404 }));
  const api = await serve({ github, model: replayModel });
  t.after(api.close);
  const run = await api.finish(input);
  assert.equal(run.status, 'failed');
  assert.match(run.events.at(-1)!.detail, /Check the issue URL/);
  assert.ok(!run.events.some(item => item.kind === 'model'));
});

test('recent runs return only the latest 20 titles for the requesting browser', () => {
  const store = createStore(':memory:');
  try {
    for (let n = 1; n <= 25; n++) store.create('one', n, 'replay');
    store.create('two', 999, 'replay');
    const list = store.recent('one');
    assert.equal(list.length, 20);
    assert.equal(list[0].issue, 25);
    assert.equal(list[19].issue, 6);
  } finally { store.close(); }
});

test('Markdown handoff includes the checklist and omits raw conversation and pasted body', async t => {
  const api = await serve();
  t.after(api.close);
  const run = await api.finish({ mode: 'custom', report: { title: 'Test <img> [link](bad)', body: 'internal-sample-87' } });
  run.chat = [{ engine: 'local', question: 'private-question', answer: 'private-answer', sources: [] }];
  const md = markdownReport(run);
  assert.match(md, /Questions for the reporter/);
  assert.match(md, /Draft reply/);
  assert.doesNotMatch(md, /internal-sample-87|private-question|private-answer|<img>|\[link\]\(bad\)/);
});

test('a review cannot write to a different repository after configuration changes', async t => {
  const options = { github: new GitHubRepository('demo/review', '', async () => Response.json(issue)),
    githubWrites: true, model: replayModel, db: ':memory:' };
  const app = createApp(options);
  t.after(app.close);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = 'http://127.0.0.1:' + address.port + '/api/runs';
  const start = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const headers = { Cookie: start.headers.get('set-cookie')!.split(';')[0], 'Content-Type': 'application/json' };
  const url = endpoint + '/' + (await start.json()).id;
  const events = await fetch(url + '/events', { headers });
  const run = JSON.parse((await events.text()).trim().split('\n').at(-1)!.slice(6)) as Run;
  assert.equal(run.writable, true);
  let requests = 0;
  options.github = new GitHubRepository('other/project', '', async () => { requests++; return Response.json(issue); });
  const decision = await fetch(url + '/decision', { method: 'POST', headers,
    body: JSON.stringify({ decision: 'approve', revision: run.proposal!.revision }) });
  assert.equal(decision.status, 403);
  assert.equal(requests, 0);
});

test('two searches returning only the original issue trigger a constrained draft and review', async t => {
  let searches = 0;
  let reviews = 0;
  let step = 0;
  const data = { ...issue, body: 'The dashboard is blank after clicking refresh on v2.1.0.' };
  const github = new GitHubRepository(input.repository, '', async url => {
    if (String(url).includes('search/issues')) { searches++; return Response.json({ items: [data] }); }
    return Response.json(data);
  });
  const api = await serve({ github, model: {
    async next(_messages, _issue, _signal, draft) {
      step++;
      const name = step === 1 ? 'read_issue' : draft?.finishOnly ? 'submit_triage' : 'search_issues';
      if (draft?.finishOnly) assert.deepEqual(draft.verdicts, ['needs_info', 'new_issue']);
      const args = name === 'read_issue' ? { issue: 103 } : name === 'search_issues' ? { query: 'dashboard blank' } :
        { verdict: 'needs_info', sources: ['issue:103'], summary: 'More details about the browser are needed.', comment: 'Which browser were you using?' };
      return { calls: [{ id: String(step), type: 'function', function: { name, arguments: JSON.stringify(args) } }], tokens: 0 };
    },
    async review() { reviews++; return { review: { supported: true, note: 'Supported by the original issue.' }, tokens: 0 }; },
  } });
  t.after(api.close);
  const run = await api.finish(input);
  assert.equal(run.status, 'review');
  assert.equal(searches, 2);
  assert.equal(step, 4);
  assert.equal(reviews, 1);
  assert.deepEqual(run.proposal?.sources, ['issue:103']);
});
