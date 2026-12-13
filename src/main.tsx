import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  CircleAlert,
  CircleDot,
  ClipboardList,
  Clipboard,
  Code2,
  FileText,
  GitBranch,
  GitMerge,
  GitPullRequest,
  ListFilter,
  LoaderCircle,
  Radar,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  Tag,
} from 'lucide-react';
import type { DeveloperBrief, Mode, Run, Timeline } from '../server/contracts.ts';
import { sampleReports } from '../server/sample-reports.ts';
import './styles.css';

type Case = { issue: number; title: string; area: string; intent: string; description: string };
type Config = { cases: Case[]; liveAI: boolean; githubRepo: string | null; githubWrites: boolean };
const modeNames: Record<Mode, string> = {
  replay: 'Demo replay',
  sample_ai: 'Live AI · samples',
  github: 'Live AI · GitHub',
};
const verdictNames = {
  regression: 'Possible regression',
  duplicate: 'Likely duplicate',
  needs_info: 'Needs information',
  new_issue: 'New issue',
};
const statusNames = {
  queued: 'Queued',
  running: 'Investigating',
  review: 'Awaiting approval',
  applying: 'Applying label',
  applied: 'Label applied',
  rejected: 'Rejected',
  cancelled: 'Stopped',
  failed: 'Run failed',
};
const eventIcons = {
  system: Activity,
  tool: Code2,
  result: FileText,
  model: Radar,
  review: ShieldCheck,
  action: Tag,
  error: CircleAlert,
};
const eventLabels = {
  system: 'System',
  tool: 'MCP tool',
  result: 'Evidence',
  model: 'Agent',
  review: 'Review',
  action: 'Action',
  error: 'Error',
};
const runKey = 'issuelens:last-run';

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'The request failed.');
  return data as T;
}

const isRunning = (run: Run | null) => run?.status === 'running' || run?.status === 'queued';
const formatDuration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

function TraceItem({ item }: { item: Timeline }) {
  const Icon = eventIcons[item.kind];
  return (
    <li className={`trace-item ${item.kind}`}>
      <span className="trace-icon">
        <Icon size={15} />
      </span>
      <div className="trace-copy">
        <strong>{item.title}</strong>
        <p>{item.detail}</p>
      </div>
      <div className="trace-meta">
        <span>{eventLabels[item.kind]}</span>
        {item.ms !== undefined && <span className="trace-time">{formatDuration(item.ms)}</span>}
      </div>
    </li>
  );
}

function BriefPanel({ brief, questions, issue, replay }: {
  brief: DeveloperBrief; questions: boolean; issue: number; replay: boolean;
}) {
  const [copyState, setCopyState] = useState('Copy brief');
  const title = questions ? 'Questions for the reporter' : 'Reproduction plan';
  const priority = brief.priority === 'Unknown' ? 'Unclear' : brief.priority;
  const fileRefs = brief.files.map(file => file.path + ' (PR #' + file.pull + ')');
  async function copyBrief() {
    const lines = [
      'Issue #' + issue + ' — ' + (replay ? 'Sample developer brief' : 'AI developer brief'),
      'Suggested priority: ' + priority, brief.impact, '',
      questions ? title : title + ' (proposed, not run)',
      ...brief.checklist.map((step, i) => (i + 1) + '. ' + step),
      ...(fileRefs.length ? ['', 'Related changes to inspect', ...fileRefs] : []),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopyState('Copied');
    } catch { setCopyState('Copy failed'); }
  }
  return (
    <section className="brief-panel card" aria-label="Developer brief">
      <div className="panel-heading">
        <ClipboardList size={17} />
        <h2>{replay ? 'Sample brief' : 'AI developer brief'}</h2>
        <button className="icon-button copy-brief" onClick={() => void copyBrief()} aria-live="polite">
          {copyState === 'Copied' ? <Check size={14} /> : <Clipboard size={14} />} {copyState}
        </button>
      </div>
      <div className="brief-body">
        <h3>Suggested priority <span className={'priority ' + brief.priority}>{priority}</span></h3>
        <p>{brief.impact}</p>
        <h3>{title}{!questions && <small>Not run</small>}</h3>
        <ol>{brief.checklist.map(step => <li key={step}>{step}</li>)}</ol>
        {brief.files.length > 0 && <>
          <h3>Files to inspect</h3>
          {brief.files.map(file => <div key={file.path} className="brief-file">
            <Code2 size={14} /><code>{file.path}</code><span>PR #{file.pull}</span>
          </div>)}
        </>}
        {copyState === 'Copy failed' && <p role="alert">Select the brief text to copy it manually.</p>}
      </div>
    </section>
  );
}

function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [selected, setSelected] = useState(101);
  const [githubIssue, setGitHubIssue] = useState('');
  const [mode, setMode] = useState<Mode>('replay');
  const [run, setRun] = useState<Run | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [queueExpanded, setQueueExpanded] = useState(false);
  const traceBody = useRef<HTMLDivElement | null>(null);
  const followTrace = useRef(true);
  const running = isRunning(run);
  const streamId = running ? run?.id : undefined;
  const selection = config?.cases.find((item) => item.issue === selected);
  const proposal = run?.proposal;
  const requestedIssue = mode === 'github' ? Number(githubIssue) : selected;
  const activeRepo = mode === 'github' ? config?.githubRepo : 'sample/storefront';
  const sourceIssue = proposal?.evidence.find(source => 'state' in source && source.number === requestedIssue);
  const report = mode === 'github'
    ? (sourceIssue && 'body' in sourceIssue ? sourceIssue.body : undefined)
    : sampleReports[selected];
  const toolCount = run?.events.filter((item) => item.kind === 'tool').length ?? 0;
  const tokens = run?.events.reduce((total, item) => total + (item.tokens ?? 0), 0) ?? 0;
  const endOfInvestigation = run?.events.find((item) =>
    ['Approval requested', 'Investigation ended', 'Investigation stopped'].includes(item.title),
  )?.at;
  const lastTime = run
    ? new Date(endOfInvestigation ?? run.updatedAt).getTime() - new Date(run.createdAt).getTime()
    : 0;

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const settings = await api<Config>('/api/config');
        if (!mounted) return;
        setConfig(settings);
        const previousKey = 'issue-investigator:last-run';
        const saved = localStorage.getItem(runKey) ?? localStorage.getItem(previousKey);
        if (saved) localStorage.setItem(runKey, saved);
        localStorage.removeItem(previousKey);
        if (saved) {
          try {
            const previous = await api<Run>(`/api/runs/${saved}`);
            if (!mounted) return;
            setRun(previous);
            setMode(previous.mode);
            if (previous.mode === 'github') setGitHubIssue(String(previous.issue));
            else setSelected(previous.issue);
          } catch {
            localStorage.removeItem(runKey);
          }
        }
      } catch (failure) {
        if (mounted) setError((failure as Error).message);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!streamId) return;
    const source = new EventSource(`/api/runs/${streamId}/events`);
    let lastStatus = 'running';
    source.onmessage = (event) => {
      const update = JSON.parse(event.data) as Run;
      lastStatus = update.status;
      setRun((current) => (current?.id === streamId && current.status !== 'cancelled' ? update : current));
      if (!isRunning(update)) source.close();
    };
    source.onerror = () => {
      if (!['queued', 'running'].includes(lastStatus)) return;
      void api<Run>(`/api/runs/${streamId}`)
        .then((update) => {
          setRun((current) => (current?.id === streamId && current.status !== 'cancelled' ? update : current));
          if (!isRunning(update)) source.close();
        })
        .catch(() => setError('The live connection was interrupted. It will reconnect automatically.'));
    };
    return () => source.close();
  }, [streamId]);

  useEffect(() => {
    const trace = traceBody.current;
    if (trace && followTrace.current && run?.events.length) trace.scrollTop = trace.scrollHeight;
  }, [run?.id, run?.events.length]);

  function select(next: number) {
    if (running || requesting) return;
    setQueueExpanded(false);
    if (mode !== 'github' && next === selected) return;
    setSelected(next);
    if (mode === 'github') setMode('replay');
    setRun(null);
    setError('');
    setCopied(false);
    localStorage.removeItem(runKey);
  }

  function changeMode(value: Mode) {
    if (value === mode) return;
    setMode(value);
    setRun(null);
    setError('');
    setCopied(false);
    localStorage.removeItem(runKey);
  }

  async function execute(task: () => Promise<Run>) {
    setRequesting(true);
    setError('');
    try {
      const result = await task();
      setRun(result);
      localStorage.setItem(runKey, result.id);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setRequesting(false);
    }
  }

  const start = () => {
    followTrace.current = true;
    setCopied(false);
    return execute(() => api<Run>('/api/runs', 'POST', { issue: requestedIssue, mode }));
  };
  const decide = (decision: 'approve' | 'reject') =>
    run &&
    proposal &&
    execute(async () => {
      try {
        return await api<Run>(`/api/runs/${run.id}/decision`, 'POST', { decision, revision: proposal.revision });
      } catch (failure) {
        setRun(await api<Run>(`/api/runs/${run.id}`).catch(() => run));
        throw failure;
      }
    });

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="top-inner">
          <div className="brand">
            <img className="brand-icon" src={new URL('./issuelens.svg', import.meta.url).href} alt="" width="39" height="39" />
            <span>IssueLens</span>
          </div>
          <span className="top-divider" />
          <div className="repo-name">
            <BookOpen size={16} />
            {activeRepo ? <span>{activeRepo.split('/')[0]} <em>/</em> <b>{activeRepo.split('/')[1]}</b></span> : <span>GitHub workspace</span>}
          </div>
          <span className="top-spacer" />
          <span className={`mode-badge ${mode !== 'replay' ? 'mode-live' : ''}`}>
            <i />
            {modeNames[mode]}
          </span>
        </div>
      </header>

      <main className="page">
        {error && (
          <div className="error-banner" role="alert">
            <CircleAlert size={17} />
            {error}
            <button onClick={() => setError('')} aria-label="Dismiss error">
              ×
            </button>
          </div>
        )}

        <div className="workspace">
          <aside className={`case-panel ${queueExpanded ? 'expanded' : ''}`} aria-label="Issue queue and settings">
            <div className="panel-heading">
              <span className="section-icon">
                <ListFilter size={16} />
              </span>
              <h2 className="desktop-queue-title">Issue queue</h2>
              <button className="queue-disclosure" aria-expanded={queueExpanded} aria-controls="queue-items" onClick={() => setQueueExpanded(!queueExpanded)}>
                Issue queue <ChevronRight size={15} />
              </button>
              <span className="count">{config?.cases.length ?? '…'}</span>
            </div>
            <div className="queue-items" id="queue-items">
              <div className="case-list">
                {config?.cases.map((item) => (
                  <button
                    key={item.issue}
                    className={`case ${mode !== 'github' && selected === item.issue ? 'selected' : ''}`}
                    onClick={() => select(item.issue)}
                    disabled={running || requesting}
                    aria-pressed={mode !== 'github' && selected === item.issue}
                  >
                    <span className="case-meta">
                      <span>#{item.issue}</span>
                      <span className="case-area">{item.area}</span>
                    </span>
                    <span className="case-title">{item.title}</span>
                  </button>
                ))}
                {!config && !error && <p className="side-note">Loading cases…</p>}
              </div>
              <div className="mode-picker">
                <label htmlFor="mode"><Radar size={15} /> Run mode</label>
                <select
                  id="mode"
                  value={mode}
                  disabled={!config || running || requesting}
                  onChange={(event) => changeMode(event.target.value as Mode)}
                >
                  <option value="replay">Demo replay</option>
                  <option value="sample_ai" disabled={!config?.liveAI}>
                    Live AI · sample records
                  </option>
                  <option value="github" disabled={!config?.liveAI || !config.githubRepo}>
                    Live AI · GitHub
                  </option>
                </select>
                <p className="side-note">
                  {mode === 'replay'
                    ? 'Sample issues with a repeatable tool sequence.'
                    : mode === 'sample_ai'
                      ? 'The model chooses tools against sample data.'
                      : `Reads issues from ${config?.githubRepo}.`}
                </p>
              </div>
            </div>
          </aside>

          <div className="main-column">
            <section className="case-header">
              <div className="graph-art" aria-hidden="true" />
              <div className="case-detail">
                <div className="issue-kicker">
                  <CircleDot size={14} />
                  <span>{mode === 'github' ? 'GitHub issue' : `Issue #${selected}`}</span>
                  {mode !== 'github' && selection && <span className="issue-category">{selection.area}</span>}
                </div>
                <h1>
                  {mode === 'github' ? 'Investigate a repository issue' : (selection?.title ?? 'Loading issue…')}
                </h1>
                {mode === 'github' ? (
                  <label className="issue-entry">
                    Issue number
                    <input
                      value={githubIssue}
                      onChange={(event) => {
                        setGitHubIssue(event.target.value);
                        setRun(null);
                        setError('');
                        setCopied(false);
                        localStorage.removeItem(runKey);
                      }}
                      inputMode="numeric"
                      placeholder="e.g. 12"
                      disabled={running || requesting}
                    />
                  </label>
                ) : (
                  <p>{selection?.description}</p>
                )}
              </div>
              <div className="case-controls">
                {running ? (
                  <button
                    className="button secondary"
                    disabled={requesting}
                    onClick={() => run && void execute(() => api<Run>(`/api/runs/${run.id}/stop`, 'POST'))}
                  >
                    <Square size={14} />
                    Stop
                  </button>
                ) : (
                  <button
                    className="button primary"
                    disabled={!config || requesting || !Number.isSafeInteger(requestedIssue) || requestedIssue < 1}
                    onClick={() => void start()}
                  >
                    {requesting ? (
                      <LoaderCircle size={16} className="spin" />
                    ) : run ? (
                      <RotateCcw size={15} />
                    ) : (
                      <Search size={16} />
                    )}
                    {run ? 'Investigate again' : 'Investigate'}
                  </button>
                )}
              </div>
            </section>

            <div className={`inspection-grid ${run ? 'has-run' : ''}`}>
              <div className="investigation-column">
                {proposal?.brief && run && (
                  <BriefPanel key={run.id} brief={proposal.brief} questions={proposal.verdict === 'needs_info'}
                    issue={run.issue} replay={run.mode === 'replay'} />
                )}
                <section className="trace-panel card">
                  <div className="panel-heading">
                    <span className="section-icon">
                      <Activity size={17} />
                    </span>
                    <h2>Investigation trace</h2>
                    <span className={`status ${run?.status ?? 'idle'}`} role="status">
                      <i />
                      {run ? statusNames[run.status] : 'Ready'}
                    </span>
                  </div>
                  {run && <div className="trace-metrics">
                    <span>
                      <Code2 size={14} />
                      <strong>{toolCount}</strong> tool calls
                    </span>
                    <span>
                      <Activity size={14} />
                      <strong>{formatDuration(lastTime)}</strong> elapsed
                    </span>
                    {run.mode !== 'replay' && (
                      <span>
                        <Radar size={14} />
                        <strong>{tokens}</strong> tokens
                      </span>
                    )}
                  </div>}
                  <div className="trace-body" ref={traceBody} role="log" aria-label="Investigation events"
                    onScroll={event => {
                      const el = event.currentTarget;
                      followTrace.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20;
                    }}>
                    {run?.events.length ? (
                      <ol className="timeline">
                        {run.events.map((item, index) => (
                          <TraceItem item={item} key={`${index}-${item.at}`} />
                        ))}
                      </ol>
                    ) : (
                      <ol className="workflow-preview" aria-label="Investigation workflow">
                        <li><span><CircleDot size={16} /></span><div><strong>Read the issue</strong><p>Identify the symptom and reported version.</p></div></li>
                        <li><span><GitMerge size={16} /></span><div><strong>Trace related changes</strong><p>Look for earlier issues, pull requests, and release evidence.</p></div></li>
                        <li><span><ClipboardList size={16} /></span><div><strong>Prepare a developer brief</strong><p>Estimate priority and suggest checks or follow-up questions.</p></div></li>
                        <li><span><Tag size={16} /></span><div><strong>Recommend a label</strong><p>Review the evidence and draft reply before approving a label.</p></div></li>
                      </ol>
                    )}
                  </div>
                </section>
              </div>
              <section className="review-panel card">
                <div className="panel-heading">
                  <span className="section-icon">
                    {proposal ? <ShieldCheck size={17} /> : <FileText size={17} />}
                  </span>
                  <h2>{proposal ? 'Review' : 'Issue report'}</h2>
                  {!proposal && requestedIssue > 0 && <span className="report-id">#{requestedIssue}</span>}
                </div>
                {proposal && run ? (
                  <div className="review-body">
                    <span className={`verdict ${proposal.verdict}`}>
                      <Tag size={14} />
                      {verdictNames[proposal.verdict]}
                    </span>
                    <p className="summary">{proposal.summary}</p>
                    <div className="evidence-list">
                      <h3>Evidence</h3>
                      {proposal.evidence.map((source) => {
                        const Icon = 'pull' in source ? GitBranch : 'mergeSha' in source ? GitPullRequest : CircleDot;
                        const content = (
                          <>
                            <Icon size={14} />
                            <span>
                              {'number' in source ? `#${source.number} ` : ''}
                              {source.title}
                            </span>
                            {source.url && <ArrowUpRight size={13} />}
                          </>
                        );
                        return source.url ? (
                          <a key={source.id} href={source.url} target="_blank" rel="noreferrer">
                            {content}
                          </a>
                        ) : (
                          <details key={source.id}>
                            <summary>
                              {content}
                              <ChevronRight size={13} />
                            </summary>
                            <p>
                              {'detail' in source ? source.detail : source.body || 'This record has no description.'}
                            </p>
                          </details>
                        );
                      })}
                    </div>
                    <div className="reply">
                      <div>
                        <h3>Draft reply</h3>
                        <button
                          className="icon-button"
                          title="Copy draft reply"
                          aria-label="Copy draft reply"
                          onClick={() =>
                            void navigator.clipboard
                              .writeText(proposal.comment)
                              .then(() => setCopied(true))
                              .catch(() =>
                                setError('The clipboard is unavailable. You can select and copy the reply.'),
                              )
                          }
                        >
                          {copied ? <Check size={15} /> : <Clipboard size={15} />}
                        </button>
                      </div>
                      <p>{proposal.comment}</p>
                    </div>
                    {run.status === 'review' && (
                      <div className="decision">
                        <p>
                          <Tag size={14} /> {proposal.label}
                        </p>
                        <div className="decision-buttons">
                          <button
                            className="button primary"
                            disabled={requesting || (run.mode === 'github' && !config?.githubWrites)}
                            onClick={() => void decide('approve')}
                          >
                            <Check size={16} />
                            Approve label
                          </button>
                          <button
                            className="button secondary"
                            disabled={requesting}
                            onClick={() => void decide('reject')}
                          >
                            Reject
                          </button>
                        </div>
                        {run.mode === 'github' && !config?.githubWrites && (
                          <p className="side-note">GitHub label writes are disabled.</p>
                        )}
                      </div>
                    )}
                    {run.action && (
                      <div className="receipt">
                        <Check size={17} />
                        <div>
                          <strong>{run.mode === 'github' ? 'Applied on GitHub' : 'Applied in this demo'}</strong>
                          <p>{run.action.label}</p>
                          {run.action.url && (
                            <a href={run.action.url} target="_blank" rel="noreferrer">
                              Open GitHub issue <ArrowUpRight size={13} />
                            </a>
                          )}
                        </div>
                      </div>
                    )}
                    {run.status === 'rejected' && <p className="review-state">Proposal rejected.</p>}
                    {report && <details className="original-report"><summary>Original issue report <ChevronRight size={14} /></summary><p>{report}</p></details>}
                  </div>
                ) : (
                  <div className="issue-report">
                    {report ? <blockquote>{report}</blockquote> : <p>{mode === 'github' ? 'Enter an issue number to investigate a report in this repository.' : 'Loading the issue report…'}</p>}
                    {mode === 'github' && activeRepo && Number.isSafeInteger(requestedIssue) && requestedIssue > 0 &&
                      <a href={`https://github.com/${activeRepo}/issues/${requestedIssue}`} target="_blank" rel="noreferrer">View issue on GitHub <ArrowUpRight size={13}/></a>}
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>

      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
