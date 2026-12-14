import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, CircleDot, ClipboardList, FileCode2, FlaskConical, GitBranch, GitPullRequest, LoaderCircle, MessageSquare, Network, Send, ShieldCheck } from 'lucide-react';
import type { Exchange, Run } from '../server/contracts.ts';
import './explore.css';
import { TestCases } from './Insights.tsx';

type Node = {
  id: string; parent?: string; kind: string; title: string; detail: string;
  icon: typeof Network; url?: string | null; short: string;
};

function graphNodes(run: Run): Node[] {
  const p = run.proposal!;
  const nodes: Node[] = [];
  const reportId = run.report ? 'report' : 'issue:' + run.issue;
  const report = run.report ?? p.evidence.find(item => 'state' in item && item.number === run.issue);
  if (report && 'body' in report) {
    nodes.push({ id: reportId, kind: run.report ? 'Pasted report' : 'Reported symptom', title: report.title || 'Custom issue',
      short: run.report ? 'Report' : '#' + run.issue, detail: report.body, url: 'url' in report ? report.url : null, icon: CircleDot });
  }
  const related = p.evidence.filter(item => 'state' in item && item.number !== run.issue);
  for (const item of related) {
    if (!('state' in item)) continue;
    nodes.push({ id: item.id, parent: reportId, kind: 'Related issue · ' + item.state, short: '#' + item.number,
      title: item.title, detail: item.body, url: item.url, icon: CircleDot });
  }
  for (const item of p.evidence) {
    if (!('files' in item)) continue;
    const match = related.find(issue => 'state' in issue &&
      (item.body.match(/#\d+\b/g)?.includes('#' + issue.number) || issue.body.match(/#\d+\b/g)?.includes('#' + item.number)));
    nodes.push({ id: item.id, parent: match?.id ?? reportId, kind: item.mergeSha ? 'Merged pull request' : 'Cited pull request',
      title: item.title, short: 'PR #' + item.number, detail: [item.body, item.mergeSha ? 'Merge commit ' + item.mergeSha : '',
        item.files.length ? 'Changed files in this record\n' + item.files.join('\n') : ''].filter(Boolean).join('\n\n'), url: item.url, icon: GitPullRequest });
  }
  for (const item of p.evidence) {
    if (!('containsFix' in item)) continue;
    const parent = 'pr:' + item.pull;
    nodes.push({ id: item.id, parent: nodes.some(node => node.id === parent) ? parent : reportId, kind: 'Release check',
      title: item.containsFix === null ? 'Tag unavailable' : item.containsFix ? 'Fix included' : 'Fix not confirmed',
      short: item.tag, detail: item.title + '\n\n' + item.detail, url: item.url, icon: GitBranch });
  }
  for (const file of p.brief?.files ?? []) {
    nodes.push({ id: 'file:' + file.path, parent: 'pr:' + file.pull, kind: 'Suggested file', title: file.path, short: 'PR #' + file.pull,
      detail: 'PR #' + file.pull + ' changed this file. Review it as a lead. IssueLens has not inspected its contents.', icon: FileCode2 });
  }
  if (nodes.length === 1) {
    nodes.push({ id: 'summary', parent: reportId, kind: 'Assessment', short: 'Derived', title: p.verdict === 'needs_info' ? 'Needs information' : 'Review findings',
      detail: p.summary, icon: ShieldCheck });
    if (p.brief) nodes.push({ id: 'checks', parent: 'summary', kind: 'Suggested next steps', short: 'Derived',
      title: p.verdict === 'needs_info' ? 'Questions for the reporter' : 'Manual checks', detail: p.brief.checklist.join('\n\n'), icon: ClipboardList });
  }
  return nodes;
}

function Graph({ nodes, selected, select, ask }: { nodes: Node[]; selected: Node; select: (id: string) => void; ask: () => void }) {
  const detail = useRef<HTMLDivElement>(null);
  function showNode(id: string) {
    select(id);
    if (window.matchMedia('(max-width: 1050px)').matches) {
      requestAnimationFrame(() => detail.current?.scrollIntoView({ block: 'nearest' }));
    }
  }
  function branch(node: Node): ReactNode {
    const children = nodes.filter(item => item.parent === node.id);
    const Icon = node.icon;
    return <li key={node.id}>
      <button className="graph-node" aria-pressed={selected.id === node.id} onClick={() => showNode(node.id)}>
        <Icon size={17} />
        <span><small>{node.kind}</small><strong>{node.title}</strong></span>
        <code>{node.short}</code>
      </button>
      {!!children.length && <ul>{children.map(branch)}</ul>}
    </li>;
  }
  return <section className="evidence-map card" aria-label="Evidence graph">
    <div className="node-tree">
      <p>Select a record to inspect it. Lines show how the records relate.</p>
      <ul>{nodes.filter(n => !n.parent).map(branch)}</ul>
    </div>
    <div className="node-detail" aria-live="polite" ref={detail}>
      <div className="issue-kicker"><selected.icon size={16} />{selected.kind} · {selected.short}</div>
      <h2>{selected.title}</h2>
      <p>{selected.detail || 'No description was supplied.'}</p>
      {selected.url && <a href={selected.url} target="_blank" rel="noreferrer">View on GitHub <ArrowUpRight size={14} /></a>}
      <button className="button secondary" onClick={ask}><MessageSquare size={14} /> Ask about this</button>
    </div>
  </section>;
}

export function Explore(props: { run: Run | null; generate: () => Promise<void>; children: ReactNode; send: (question: string) => Promise<Exchange[]> }) {
  return props.run?.proposal ? <Results {...props} run={props.run} /> : props.children;
}

function Results({ run, children, send, generate }: {
  run: Run; generate: () => Promise<void>; children: ReactNode; send: (question: string) => Promise<Exchange[]>;
}) {
  const [view, setView] = useState<'review' | 'graph' | 'chat' | 'tests'>('review');
  const nodes = graphNodes(run);
  const [selection, setSelection] = useState('');
  const selected = nodes.find(node => node.id === selection) ?? nodes[0];
  const [history, setHistory] = useState(run.chat ?? []);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const live = run.localChecks ? false : run.mode === 'custom' ? run.report?.live : run.mode !== 'replay';
  const suggestions = ['Why this verdict?', run.proposal?.brief?.files.length ? 'Which files should I inspect?' : 'What should I check next?', 'What is the impact?'];
  useEffect(() => {
    if (view === 'chat' && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [view, history, busy]);
  async function ask(text: string) {
    if (busy || text.trim().length < 2 || history.length >= 20) return;
    setBusy(true);
    setQuestion(text);
    setError('');
    try {
      setHistory(await send(text.trim()));
      setQuestion('');
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  function inspect(id: string) { setSelection(id); setView('graph'); }
  function askSelected() {
    const prompt = selected.kind === 'Suggested file' ? 'Which files should I inspect and why?'
      : selected.kind === 'Release check' ? 'What does the release check for ' + selected.short + ' establish?'
      : selected.id === 'checks' ? 'What are the next steps?' : 'Explain the evidence for ' + selected.short + '.';
    if (!busy && !question) setQuestion(prompt);
    setView('chat');
    requestAnimationFrame(() => input.current?.focus());
  }
  return <>
    <nav className="result-nav" aria-label="Investigation views">
      <button aria-pressed={view === 'review'} onClick={() => setView('review')}><ShieldCheck size={16} />Review</button>
      <button aria-pressed={view === 'graph'} onClick={() => setView('graph')}><Network size={16} />Evidence graph</button>
      <button aria-pressed={view === 'chat'} onClick={() => setView('chat')}><MessageSquare size={16} />Ask IssueLens</button>
      <button aria-pressed={view === 'tests'} onClick={() => setView('tests')}><FlaskConical size={16} />Test cases</button>
    </nav>
    <div hidden={view !== 'review'}>{children}</div>
    <div hidden={view !== 'tests'}><TestCases run={run} generate={generate} inspect={inspect} /></div>
    {view === 'graph' && selected && <Graph nodes={nodes} selected={selected} select={setSelection} ask={askSelected} />}
    {view === 'chat' && <section className="issue-chat card" aria-label="Investigation chat">
      <div className="panel-heading">
        <MessageSquare size={16} /><h2>{live ? 'AI follow-up' : 'Local follow-up'}</h2>
        <span className="count">{history.length} / 20</span>
      </div>
      <div className="chat-scroll" role="log" aria-live="polite" ref={log}>
        <p className="chat-note">{live ? 'Answers use this run and recent questions. Check citations before acting.' : 'Local answers use keyword matching on this run. Select a prompt or ask about priority, files, the release, or the draft reply.'}</p>
        {history.map((item, i) => <div className="exchange" key={i}>
          <p className="question-bubble">{item.question}</p>
          <small>{item.engine === 'ai' ? 'IssueLens AI' : item.engine === 'fallback' ? 'AI unavailable · Local answer' : 'Local answer'}</small>
          <p>{item.answer}</p>
          <div className="citations">{item.sources.map(id => <button key={id} onClick={() => inspect(id)}>{nodes.find(n => n.id === id)?.short ?? id}<ChevronRight size={12} /></button>)}</div>
        </div>)}
        {busy && <div className="exchange"><p className="question-bubble">{question}</p><small>Reading the evidence…</small></div>}
        {error && <p role="alert">{error}</p>}
      </div>
      {history.length < 20 ? <form className="composer" onSubmit={e => { e.preventDefault(); void ask(question); }}>
        <div className="prompts">{suggestions.map(s => <button type="button" disabled={busy} key={s} onClick={() => void ask(s)}>{s}</button>)}</div>
        <div className="ask-row">
          <textarea ref={input} value={question} maxLength={500} disabled={busy} aria-label="Follow-up question" placeholder="Ask about this investigation…" rows={2}
            onChange={e => setQuestion(e.target.value)} onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask(question); }
            }} />
          <button className="button primary" aria-label="Send question" disabled={busy || question.trim().length < 2}>
            {busy ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />}
          </button>
        </div>
        <p className="side-note">Questions are saved with this run{live ? ' and sent to the configured model' : ''}. Chat cannot change GitHub.</p>
      </form> : <p className="chat-note">This chat is full. Investigate again to start a new discussion.</p>}
    </section>}
  </>;
}
