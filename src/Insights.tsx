import { useEffect, useRef, useState } from 'react';
import { Activity, ChartNoAxesColumn, Check, ChevronRight, CircleAlert, CircleDashed, Clipboard, FlaskConical, LoaderCircle, ShieldCheck, X } from 'lucide-react';
import type { Run, TestPlan } from '../server/contracts.ts';
import { confidence, sourceGroup } from '../server/insights.ts';
import type { Analytics } from '../server/insights.ts';
import './insights.css';

export function Confidence({ run }: { run: Run }) {
  const score = confidence(run);
  if (!score) return null;
  return <details className={'confidence ' + score.level.toLowerCase()}>
    <summary><ShieldCheck size={15} />Evidence confidence <b>{score.level}</b><ChevronRight size={14}/></summary>
    <div>{score.reasons.map(reason => <p key={reason}>{reason}</p>)}<p>{score.gap}</p>
      <small>Based on cited evidence. This rating does not measure the probability of a bug.</small></div>
  </details>;
}

export function ActivityRail({ run }: { run: Run }) {
  const [clock, setClock] = useState(Date.now);
  const active = ['queued', 'running', 'applying'].includes(run.status);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  const event = run.events.at(-1);
  const stopped = run.status === 'failed' || run.status === 'cancelled';
  const lightweight = run.report || run.localChecks;
  const steps = lightweight ? ['Read report', 'Check details', 'Brief'] : ['Investigate', 'Check evidence', 'Brief', 'Decision'];
  const latest = run.events.findLast(e => ['Checking evidence', 'Evidence review requested another check', 'Preparing developer brief', 'Analyzing report', 'Report checked'].includes(e.title));
  const skipped = run.events.some(e => e.title === 'Developer brief unavailable') || (!!run.proposal && !run.proposal.brief);
  const current = run.proposal ? steps.length - 1 : latest?.title === 'Preparing developer brief' || latest?.title === 'Analyzing report' ? 2 :
    latest?.title === 'Checking evidence' || latest?.title === 'Report checked' ? 1 : 0;
  const pending = run.status === 'review';
  const past = run.status === 'applied' || run.status === 'complete' || run.status === 'rejected';
  const message = pending ? run.mode === 'github' && !run.writable ? 'Ready for read-only review' : 'Waiting for your decision' :
    run.status === 'applying' ? 'Applying the approved label' : event?.title ?? 'Starting investigation';
  return <section className="activity-rail card" aria-label="Investigation stages">
    <ol>{steps.map((step, i) => {
      const state = i === 2 && skipped ? 'skipped' : i < current || past ? 'done' :
        i > current ? 'future' : stopped ? 'stopped' : pending ? 'waiting' : 'active';
      const Icon = state === 'done' ? Check : state === 'active' ? LoaderCircle : state === 'stopped' ? CircleAlert : CircleDashed;
      return <li key={step} className={state} aria-current={state === 'active' || state === 'waiting' ? 'step' : undefined}>
        <span><Icon size={14} className={state === 'active' ? 'spin' : ''} /></span>
        <strong>{step}{state === 'skipped' && ' skipped'}</strong>
      </li>;
    })}</ol>
    <div className="activity-caption"><Activity size={14} /><span aria-live="polite">{message}</span>
      {active && <time>{Math.max(0, Math.floor((clock - Date.parse(run.createdAt)) / 1000))}s</time>}
    </div>
  </section>;
}

export function TestCases({ run, generate, inspect }: {
  run: Run; generate: () => Promise<void>; inspect: (id: string) => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copy, setCopy] = useState('Copy tests');
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!busy) return;
    const start = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);
  const plan = run.testPlan;
  const needsInfo = run.proposal!.verdict === 'needs_info';
  const engine = plan?.engine ?? (run.mode === 'replay' ? 'sample' : run.localChecks || (run.report && !run.report.live) ? 'local' : 'ai');
  const label: Record<TestPlan['engine'], string> = { ai: 'AI-generated', sample: 'Demo examples', local: 'Local templates' };
  async function create() {
    setElapsed(0); setBusy(true); setError('');
    try { await generate(); } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function copyCases() {
    if (!plan) return;
    const text = plan.cases.map((item, i) => [i + 1 + '. ' + item.title, 'Given ' + item.given, 'When ' + item.when,
      'Then ' + item.then, 'Source ' + item.source].join('\n')).join('\n\n');
    try { await navigator.clipboard.writeText(label[plan.engine] + ' · Not run\n\n' + text); setCopy('Copied'); }
    catch { setCopy('Copy unavailable'); }
  }
  return <section className="test-cases card" aria-label="Regression test cases">
    <div className="panel-heading"><FlaskConical size={17} /><h2>Regression tests</h2>
      {plan && <button className="icon-button" onClick={() => void copyCases()}><Clipboard size={14}/>{copy}</button>}
    </div>
    <div className="test-content">
      {needsInfo ? <><h3>More details needed</h3><p>Confirm the following before designing a regression test. Update the report and investigate again.</p>
        <ul>{(run.proposal!.brief?.checklist ?? ['Which steps reproduce the symptom?', 'What result did you expect?']).map(item => <li key={item}>{item}</li>)}</ul></> :
      !plan ? <>
        <h3>Plan what to verify</h3>
        <p>{engine === 'ai' ? 'The configured model will use the report and cited evidence to suggest test cases.' :
          engine === 'sample' ? 'Explore example tests for the original report and the 100-row boundary.' :
          'Prepare manual checks from this report using local templates. AI is off for this run.'} No tests will be executed.</p>
        <button className="button primary" disabled={busy} onClick={() => void create()}>{busy ? <LoaderCircle className="spin" size={15}/> : <FlaskConical size={15}/>}
          {busy ? 'Preparing tests…' : engine === 'ai' ? 'Generate AI tests' : engine === 'sample' ? 'Show sample tests' : 'Prepare local tests'}</button>
        {busy && <p className="side-note">Drafting cases · {elapsed}s. The first request can take a few minutes while the model loads.</p>}
        {error && <p role="alert">{error}</p>}
      </> : <>
        <p className="test-summary">{plan.cases.length} cases · {label[plan.engine]} · Not run</p>
        {plan.engine === 'ai' && <p>Review each expected result against the linked evidence before using these cases.</p>}
        {plan.cases.map((item, i) => <article key={i}>
          <h3><small>{String(i + 1).padStart(2, '0')}</small>{item.title}</h3>
          <dl>{(['given','when','then'] as const).map(key => <div key={key}><dt>{key}</dt><dd>{item[key]}</dd></div>)}</dl>
          <button className="example-link" onClick={() => inspect(item.source)}>View evidence · {item.source}<ChevronRight size={13}/></button>
        </article>)}
      </>}
    </div>
  </section>;
}

const verdictNames = { regression: 'Possible regression', duplicate: 'Likely duplicate', needs_info: 'Needs information', new_issue: 'New issue', ready: 'Ready to verify' };

export function Dashboard({ run, disabled, load, open }: {
  run: Run | null; disabled: boolean; load: () => Promise<Analytics[]>; open: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Analytics[]>([]);
  const [selection, setSelection] = useState('');
  const [status, setStatus] = useState('');
  async function show() {
    setStatus('Loading investigations…');
    dialog.current?.showModal();
    try {
      const groups = await load();
      setData(groups); setSelection(run ? sourceGroup(run) : groups[0]?.name || '');
      setStatus(groups.length ? '' : 'Investigate an issue to start tracking activity in this browser.');
    } catch { setStatus('Could not load this session. Close the dashboard and try again.'); }
  }
  function visit(id: string) { dialog.current?.close(); open(id); }
  const group = data.find(g => g.name === selection) ?? data[0];
  const max = group ? Math.max(1, ...group.days.map(d => d.count)) : 1;
  return <>
    <button className="history-launch" aria-label="Analytics" title="Repository analytics" disabled={disabled} onClick={() => void show()}>
      <ChartNoAxesColumn size={16}/><span>Analytics</span>
    </button>
    <dialog className="analytics" ref={dialog} aria-labelledby="analytics-title">
      <header><div><h2 id="analytics-title">Repository analytics</h2><p>Your session · Last 7 calendar days · UTC</p></div>
        <button className="icon-button" aria-label="Close analytics" onClick={() => dialog.current?.close()}><X size={19}/></button></header>
      {status ? <p role="status">{status}</p> : group && <>
        <select aria-label="Filter repository" value={group.name} onChange={e => setSelection(e.target.value)}>
          {data.map(g => <option key={g.name}>{g.name}</option>)}
        </select>
        <div className="metrics">{[['Investigations',group.runs],['With findings',group.finished],['High priority',group.high],['Test cases',group.testCases]].map(([name, value]) =>
          <div key={name}><small>{name}</small><strong>{value}</strong></div>)}</div>
        <div className="charts">
          <section><h3>Runs by day</h3><div className="daily">{group.days.map(d =>
            <div key={d.date} title={d.date + ' · ' + d.count + ' runs'}><b>{d.count}</b><i style={{ height: Math.max(2,d.count / max * 86) }} />
              <small>{new Date(d.date).toLocaleDateString('en-GB',{ timeZone:'UTC', day:'2-digit',month:'short' })}</small></div>)}</div></section>
          <section><h3>Findings</h3>
            {(Object.keys(verdictNames) as (keyof typeof verdictNames)[]).map(key => <div className="finding" key={key}>
              <span>{verdictNames[key]}</span><div><i style={{ width: 100 * group.verdicts[key] / Math.max(1,group.finished) + '%' }}/></div><b>{group.verdicts[key]}</b>
            </div>)}</section>
        </div>
        <p>{group.pending} awaiting review · {group.applied} labels applied{group.name === 'Sample records' && ' in demo'} · {group.failed} failed runs. Each rerun counts separately.</p>
        <h3>Recurring issues</h3>
        {group.recurring.length ? group.recurring.map(item => <button className="dash-link" key={item.number} onClick={() => visit(item.runId)}>
          <span>#{item.number} {item.title}<small>Cited by {item.issues.length} distinct reports · {item.issues.slice(0,6).map(n => '#' + n).join(', ')}</small></span>
          <ChevronRight size={15}/></button>) : <p>No earlier issue was cited by two distinct reports in this group.</p>}
        {!!group.attention.length && <><h3>Recent reviews</h3>{group.attention.map(item => <button className="dash-link" key={item.id} onClick={() => visit(item.id)}>
          <span>{item.issue ? '#' + item.issue + ' ' : ''}{item.title}<small>{item.reason}</small></span><ChevronRight size={15}/></button>)}</>}
      </>}
    </dialog>
  </>;
}
