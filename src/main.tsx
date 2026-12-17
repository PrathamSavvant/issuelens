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
  Plus,
  Clipboard,
  Code2,
  FileText,
  GitBranch,
  GitMerge,
  Link2,
  Download,
  History,
  X,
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
import { githubTarget, repositoryTarget } from '../server/github-target.ts';
import type { IssueChoice } from '../server/github-target.ts';
import { browseIssues, browserCopy } from './github.ts';
import { downloadReport } from './report.ts';
import { Dashboard, ActivityRail, Confidence } from './Insights.tsx';
import { Explore } from './Explore.tsx';
import type { DeveloperBrief, Exchange, Report, Mode, RecentRun, Run, TestPlan, Timeline } from '../server/contracts.ts';
import { sampleReports } from '../server/sample-reports.ts';
import './styles.css';

type Case = { issue: number; title: string; area: string; intent: string; description: string };
type Config = { cases: Case[]; liveAI: boolean; githubRepo: string | null; githubWrites: boolean; browserReads: boolean };
const modeNames: Record<Mode, string> = {
  custom: 'Custom issue',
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
  complete: 'Report ready',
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

function BriefPanel({ brief, questions, run }: {
  brief: DeveloperBrief; questions: boolean; run: Run;
}) {
  const heading = run.mode === 'replay' ? 'Sample brief' : run.localChecks || (run.report && (!run.report.live || run.analysisFallback)) ? 'Local brief' : 'AI developer brief';
  const [copyState, setCopyState] = useState('Copy brief');
  const title = questions ? 'Questions for the reporter' : 'Reproduction plan';
  const priority = brief.priority === 'Unknown' ? 'Unclear' : brief.priority;
  const fileRefs = brief.files.map(file => file.path + ' (PR #' + file.pull + ')');
  async function copyBrief() {
    const lines = [
      (run.report ? run.report.title || 'Custom report' : 'Issue #' + run.issue) + ' — ' + heading,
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
        <h2>{heading}</h2>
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
  const [choices, setChoices] = useState<IssueChoice[] | null>(null);
  const [lookupError, setLookupError] = useState('');
  const [githubAI, setGitHubAI] = useState(false);
  const [recent, setRecent] = useState<RecentRun[]>([]);
  const [filter, setFilter] = useState('');
  const historyDialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<Mode>('replay');
  const [draft, setDraft] = useState<Report>({ title: '', body: '', live: false });
  const custom = mode === 'custom';
  const samples = mode === 'replay' || mode === 'sample_ai';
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
  const target = githubTarget(githubIssue, config?.githubRepo);
  const repoInput = mode === 'github' ? repositoryTarget(githubIssue, config?.githubRepo) : null;
  const requestedIssue = custom ? 0 : mode === 'github' ? run?.issue ?? target?.issue ?? 0 : selected;
  const activeRepo = mode === 'github' ? run?.repository ?? target?.repository ?? repoInput ?? config?.githubRepo : 'sample/storefront';
  const checksOnly = mode === 'github' && (run?.localChecks ?? !githubAI);
  const canWrite = !!(config?.githubWrites && run?.writable && config.githubRepo &&
    run.repository?.toLowerCase() === config.githubRepo.toLowerCase());
  const matches = recent.filter(item => [item.title, item.repository, '#' + item.issue, item.mode, statusNames[item.status]]
    .join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  const sourceIssue = proposal?.evidence.find(source => 'state' in source && source.number === requestedIssue);
  const report = custom ? draft.body : mode === 'github'
    ? (sourceIssue && 'body' in sourceIssue ? sourceIssue.body : undefined)
    : sampleReports[selected];
  const toolCount = run?.events.filter((item) => item.kind === 'tool').length ?? 0;
  const tokens = run?.events.reduce((total, item) => total + (item.tokens ?? 0), 0) ?? 0;
  const endOfInvestigation = run?.events.find((item) =>
    ['Approval requested', 'Report ready', 'Investigation ended', 'Investigation stopped'].includes(item.title),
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
        setGitHubAI(settings.liveAI);
        const previousKey = 'issue-investigator:last-run';
        const saved = localStorage.getItem(runKey) ?? localStorage.getItem(previousKey);
        if (saved) localStorage.setItem(runKey, saved);
        localStorage.removeItem(previousKey);
        if (saved) {
          try {
            const previous = await api<Run>(`/api/runs/${saved}`);
            if (!mounted) return;
            restore(previous);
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

  function restore(previous: Run) {
    setRun(previous);
    setMode(previous.mode);
    setQueueExpanded(false);
    setCopied(false);
    setError('');
    followTrace.current = true;
    if (previous.report) setDraft(previous.report);
    else if (previous.mode === 'github') {
      setGitHubIssue(previous.repository ? 'https://github.com/' + previous.repository + '/issues/' + previous.issue : String(previous.issue));
      setGitHubAI(!previous.localChecks);
    } else setSelected(previous.issue);
  }

  async function showHistory() {
    setRequesting(true);
    try {
      setRecent(await api<RecentRun[]>('/api/runs'));
      setFilter('');
      historyDialog.current?.showModal();
    } catch (failure) { setError((failure as Error).message); }
    finally { setRequesting(false); }
  }

  async function reopen(id: string) {
    historyDialog.current?.close();
    setRequesting(true);
    try {
      const saved = await api<Run>('/api/runs/' + id);
      restore(saved);
      localStorage.setItem(runKey, saved.id);
      window.scrollTo(0, 0);
    } catch { setError('This investigation is no longer available in this session.'); }
    finally { setRequesting(false); }
  }

  function select(next: number) {
    if (running || requesting) return;
    setQueueExpanded(false);
    if (samples && next === selected) return;
    setSelected(next);
    if (!samples) setMode('replay');
    setRun(null);
    setError('');
    setCopied(false);
    localStorage.removeItem(runKey);
  }

  function changeMode(value: Mode) {
    setQueueExpanded(false);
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

  function changeLink(value: string) {
    setGitHubIssue(value);
    setChoices(null);
    setLookupError('');
    editReport();
  }

  async function findIssues(repository: string) {
    setRequesting(true);
    setLookupError('');
    setChoices(null);
    try {
      const fromServer = () => api<IssueChoice[]>('/api/github/issues', 'POST', { repository });
      setChoices(await (config?.browserReads ? browseIssues(repository).catch(fromServer) : fromServer()));
    } catch (failure) {
      setLookupError((failure as Error).message);
    } finally { setRequesting(false); }
  }

  const start = () => {
    if (repoInput) return findIssues(repoInput);
    followTrace.current = true;
    setCopied(false);
    return execute(async () => {
      if (mode === 'github' && target) {
        const browserIssue = config?.browserReads ? await browserCopy(target.repository, target.issue) : undefined;
        return api<Run>('/api/runs', 'POST', { mode, ...target, browserIssue, localChecks: !githubAI });
      }
      return api<Run>('/api/runs', 'POST', custom ? { mode, report: draft } : { issue: requestedIssue, mode });
    });
  };
  function editReport() {
    setRun(null);
    setError('');
    setCopied(false);
    localStorage.removeItem(runKey);
  }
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
            {custom ? <span>Standalone report</span> : activeRepo ? <span>{activeRepo.split('/')[0]} <em>/</em> <b>{activeRepo.split('/')[1]}</b></span> : <span>GitHub workspace</span>}
          </div>
          <span className="top-spacer" />
          <Dashboard run={run} disabled={!config || requesting || running} load={() => api('/api/analytics')} open={id => void reopen(id)} />
          <button className="history-launch" disabled={!config || requesting || running} onClick={() => void showHistory()} aria-label="History" title="Recent investigations">
            <History size={16} /><span>History</span>
          </button>
          <span className={`mode-badge ${mode !== 'replay' ? 'mode-live' : ''}`}>
            <i />
            {custom ? draft.live ? 'Live AI · report' : 'Local checks' : checksOnly ? 'GitHub · local' : modeNames[mode]}
          </span>
        </div>
      </header>

      <dialog className="recent" ref={historyDialog} aria-labelledby="recent-title">
        <header><h2 id="recent-title">Recent investigations</h2>
          <button className="icon-button" aria-label="Close history" onClick={() => historyDialog.current?.close()}><X size={18} /></button>
        </header>
        <p>Up to 20 runs from this browser session in the last 7 days.</p>
        <input aria-label="Search history" type="search" placeholder="Search by title, repository or issue number" value={filter} onChange={e => setFilter(e.target.value)} />
        <div className="recent-list">
          {matches.map(item => <button key={item.id} onClick={() => void reopen(item.id)} aria-current={run?.id === item.id}>
            <span><small>{item.mode === 'github' ? item.repository || 'GitHub' : modeNames[item.mode]} {item.issue ? '#' + item.issue : ''}</small>
              <strong>{item.title}</strong><small>{statusNames[item.status]} · {new Date(item.updatedAt).toLocaleString()}</small></span>
            <ChevronRight size={16} />
          </button>)}
          {!matches.length && <p>{recent.length ? 'No matching investigations.' : 'Start an investigation to see it here.'}</p>}
        </div>
      </dialog>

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
              <button className="custom-launch" aria-pressed={custom} disabled={running || requesting}
                onClick={() => { changeMode('custom'); if (custom && run) { editReport(); setDraft({ title: '', body: '', live: false }); } }}>
                <Plus size={16} />{custom && run ? 'New report' : 'Custom issue'}
              </button>
              <button className="custom-launch github-launch" aria-pressed={mode === 'github'} disabled={!config || running || requesting}
                onClick={() => { changeMode('github'); changeLink(''); setGitHubAI(!!config?.liveAI); }}>
                <Link2 size={16} />{mode === 'github' && run ? 'Another GitHub link' : 'GitHub issue'}
              </button>
              <div className="case-list">
                {config?.cases.map((item) => (
                  <button
                    key={item.issue}
                    className={`case ${samples && selected === item.issue ? 'selected' : ''}`}
                    onClick={() => select(item.issue)}
                    disabled={running || requesting}
                    aria-pressed={samples && selected === item.issue}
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
                  <option value="custom">Custom issue</option>
                  <option value="replay">Demo replay</option>
                  <option value="sample_ai" disabled={!config?.liveAI}>
                    Live AI · sample records
                  </option>
                  <option value="github">
                    GitHub issue
                  </option>
                </select>
                <p className="side-note">
                  {custom ? 'Analyze a pasted report without connecting to GitHub.' : mode === 'replay'
                    ? 'Sample issues with a repeatable tool sequence.'
                    : mode === 'sample_ai'
                      ? 'The model chooses tools against sample data.'
                      : config?.githubRepo ? `Limited to ${config.githubRepo}.` : 'Paste a public repository or issue link.'}
                </p>
              </div>
            </div>
          </aside>

          <div className="main-column">
            <section className={(custom && !run) || mode === 'github' ? 'case-header entry-header' : 'case-header'}>
              <div className="graph-art" aria-hidden="true" />
              <div className="case-detail">
                <div className="issue-kicker">
                  <CircleDot size={14} />
                  <span>{custom ? 'Custom issue' : mode === 'github' ? requestedIssue > 0 ? 'GitHub issue #' + requestedIssue : 'GitHub issue' : `Issue #${selected}`}</span>
                  {samples && selection && <span className="issue-category">{selection.area}</span>}
                </div>
                <h1>
                  {custom ? run ? draft.title.trim() || 'Custom report' : 'Analyze a bug report' : mode === 'github' ? (sourceIssue?.title || (run ? 'Issue #' + run.issue : 'Investigate a GitHub issue')) : (selection?.title ?? 'Loading issue…')}
                </h1>
                {custom ? run ? <p>{run.analysisFallback ? 'AI unavailable. Showing local checks.' : draft.live ? 'AI analysis of the pasted report.' : 'Local checks only.'} No GitHub changes.</p> : (
                  <div className="report-form">
                    <label>Title <small>Optional</small><input placeholder="Short description of the bug" maxLength={140}
                      value={draft.title} disabled={requesting} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
                    <label>Issue description <small>{draft.body.length} / 3,000</small>
                      <textarea placeholder="Paste the report here. Include the version, steps, what happened and what you expected." rows={6}
                        maxLength={3000} value={draft.body} disabled={requesting} onChange={event => setDraft({ ...draft, body: event.target.value })} />
                    </label>
                    <label className="live-choice"><input type="checkbox" checked={draft.live} disabled={!config?.liveAI || requesting}
                      onChange={event => setDraft({ ...draft, live: event.target.checked })} /> Use live AI</label>
                    <p className="side-note">{draft.live ? 'The report and follow-up questions go to the configured model. ' :
                      'Local checks look for missing details. '}{!config?.liveAI && 'Configure Groq, Ollama or OpenAI to enable AI analysis. '}
                      Reports are saved on this server. Remove secrets before submitting.</p>
                  </div>
                ) : mode === 'github' ? (
                  <div className="report-form github-form">
                    <label>{config?.githubRepo ? 'Issue number or link for ' + config.githubRepo : 'Public GitHub repository or issue URL'}
                      <input value={githubIssue} autoComplete="off" spellCheck={false}
                        onChange={event => changeLink(event.target.value)}
                        onKeyDown={event => { if (event.key === 'Enter' && (target || repoInput) && !running && !requesting && (!githubAI || config?.liveAI)) void start(); }}
                        placeholder={config?.githubRepo ? 'e.g. 12' : 'https://github.com/owner/repo'}
                        maxLength={600} disabled={running || requesting} />
                    </label>
                    {githubIssue.trim() && !target && !repoInput && <p role="alert" className="invalid-link">{config?.githubRepo
                      ? 'Use an issue number or a link from ' + config.githubRepo + '.' : 'Use owner/repo, a repository URL or a link ending in /issues/123.'}</p>}
                    {repoInput && lookupError && <p className="invalid-link" role="alert">{lookupError}</p>}
                    {repoInput && choices && (choices.length ? <div className="issue-picker">
                      <p role="status">Choose a recently updated issue</p>
                      <div>{choices.map(item => <button key={item.number} disabled={requesting}
                        onClick={() => changeLink('https://github.com/' + repoInput + '/issues/' + item.number)}>
                        <span>#{item.number}</span><strong>{item.title}</strong><small>{item.state}</small>
                      </button>)}</div>
                    </div> : <p className="side-note" role="status">No issues found. Try a direct issue link or another repository.</p>)}
                    {!config?.githubRepo && !githubIssue && <button className="example-link" disabled={requesting}
                      onClick={() => changeLink('https://github.com/react/react/issues/24502')}>Try React #24502 <ChevronRight size={13}/></button>}
                    <label className="live-choice"><input type="checkbox" checked={githubAI} disabled={running || requesting || (!config?.liveAI && !githubAI)}
                      onChange={event => { setGitHubAI(event.target.checked); editReport(); }} /> Use live AI</label>
                    <p className="side-note">{repoInput ? 'Choose an issue to investigate from this repository.' : githubAI ? 'The configured model can search related issues, PRs and release tags.' :
                      'Local checks read this issue only.'} {!config?.liveAI && 'Connect Groq, Ollama or OpenAI for AI investigation. '}
                      {githubAI && (run ? canWrite : config?.githubWrites) ? 'Labels require approval.' : 'Read-only access.'}</p>
                  </div>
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
                    disabled={!config || requesting || (custom ? draft.body.trim().length < 8 || (draft.live && !config.liveAI) : mode === 'github' ? (!target && !repoInput) || (githubAI && !config.liveAI) : !Number.isSafeInteger(requestedIssue) || requestedIssue < 1 || (mode === 'sample_ai' && !config.liveAI))}
                    onClick={() => void start()}
                  >
                    {requesting ? (
                      <LoaderCircle size={16} className="spin" />
                    ) : run ? (
                      <RotateCcw size={15} />
                    ) : (
                      <Search size={16} />
                    )}
                    {repoInput ? requesting ? 'Finding issues…' : 'Find issues' : custom ? run ? 'Analyze again' : 'Analyze report' : run ? 'Investigate again' : 'Investigate'}
                  </button>
                )}
                {run?.proposal && <button className="button secondary" onClick={() => downloadReport(run)}><Download size={15} />Export report</button>}
                {custom && run && !running && <button className="button secondary" disabled={requesting} onClick={editReport}>Edit report</button>}
              </div>
            </section>

            {run?.status === 'failed' && <div className="run-error" role="alert"><CircleAlert size={16} />
              <span>{run.events.at(-1)?.detail}</span>
              {mode === 'github' && githubAI && <button className="button secondary" onClick={() => { setGitHubAI(false); editReport(); }}>Switch to local checks</button>}
            </div>}
            {run?.browserSource && <p className="side-note">The browser loaded this public issue. The server could not independently verify the selected report.</p>}
            {run?.mode === 'github' && run.analysisFallback && <p className="run-error" role="status">AI review was unavailable. Showing local checks on the loaded issue only.</p>}
            {run && <ActivityRail key={'stages-' + run.id} run={run} />}
            {(!custom || run) && <Explore key={run?.id} run={run} generate={async () => {
              if (!run) return;
              const testPlan = await api<TestPlan>('/api/runs/' + run.id + '/tests', 'POST', {});
              setRun(current => current?.id === run.id ? { ...current, testPlan } : current);
            }} send={question => api<Exchange[]>(`/api/runs/${run!.id}/chat`, 'POST', { question })}>
            <div className={`inspection-grid ${run ? 'has-run' : ''}`}>
              <div className="investigation-column">
                {proposal?.brief && run && (
                  <BriefPanel key={run.id} brief={proposal.brief} questions={proposal.verdict === 'needs_info'}
                    run={run} />
                )}
                <section className="trace-panel card">
                  <div className="panel-heading">
                    <span className="section-icon">
                      <Activity size={17} />
                    </span>
                    <h2>Investigation trace</h2>
                    <span className={`status ${run?.status ?? 'idle'}`} role="status">
                      <i />
                      {run?.mode === 'github' && run.status === 'review' && !canWrite ? 'Review ready' : run ? statusNames[run.status] : 'Ready'}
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
                    {run.mode !== 'replay' && !checksOnly && (!custom || draft.live) && (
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
                        {checksOnly ? <>
                          <li><span><ClipboardList size={16} /></span><div><strong>Check the report</strong><p>Look for a version, reproduction steps and the actual and expected results.</p></div></li>
                          <li><span><FileText size={16} /></span><div><strong>Prepare a reply</strong><p>Review missing details or manual checks. Download the report for a teammate.</p></div></li>
                        </> : <>
                        <li><span><GitMerge size={16} /></span><div><strong>Trace related changes</strong><p>Look for earlier issues, pull requests, and release evidence.</p></div></li>
                        <li><span><ClipboardList size={16} /></span><div><strong>Prepare a developer brief</strong><p>Estimate priority and suggest checks or follow-up questions.</p></div></li>
                        <li><span><Tag size={16} /></span><div><strong>Recommend a label</strong><p>Review the evidence and draft reply before approving a label.</p></div></li>
                        </>}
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
                      {(custom || checksOnly) && proposal.verdict === 'new_issue' ? 'Ready to verify' : verdictNames[proposal.verdict]}
                    </span>
                    <p className="summary">{proposal.summary}</p>
                    <Confidence run={run} />
                    <div className="evidence-list">
                      <h3>Evidence</h3>
                      {run.report && <p className="summary pasted-text">{run.report.body}</p>}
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
                            disabled={requesting || (run.mode === 'github' && !canWrite)}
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
                        {run.mode === 'github' && !canWrite && (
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
                    {!custom && report && <details className="original-report"><summary>Original issue report <ChevronRight size={14} /></summary><p>{report}</p></details>}
                  </div>
                ) : (
                  <div className="issue-report">
                    {report ? <blockquote>{report}</blockquote> : <p>{mode === 'github' ? 'Choose a GitHub issue to load its report and inspect the evidence.' : 'Loading the issue report…'}</p>}
                    {mode === 'github' && activeRepo && Number.isSafeInteger(requestedIssue) && requestedIssue > 0 &&
                      <a href={`https://github.com/${activeRepo}/issues/${requestedIssue}`} target="_blank" rel="noreferrer">View issue on GitHub <ArrowUpRight size={13}/></a>}
                  </div>
                )}
              </section>
            </div>
            </Explore>}
          </div>
        </div>

      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
