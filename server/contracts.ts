import { validRepository } from './github-target.ts';
import { z } from 'zod';

export const labels = {
  duplicate: 'triage: duplicate',
  regression: 'triage: possible regression',
  needs_info: 'triage: needs information',
  new_issue: 'triage: new issue',
} as const;

export const Verdict = z.enum(['duplicate', 'regression', 'needs_info', 'new_issue']);
export const Mode = z.enum(['replay', 'sample_ai', 'github', 'custom']);
export type Mode = z.infer<typeof Mode>;
export const IssueNumber = z.number().int().positive().max(999999999);
export const Report = z.object({
  title: z.string().trim().max(140).default(''),
  body: z.string().trim().min(8).max(3000),
  live: z.boolean().default(false),
}).strict();
export type Report = z.infer<typeof Report>;
export const NewRun = z.union([
  z.object({ mode: Mode.exclude(['custom', 'github']), issue: IssueNumber }).strict(),
  z.object({
    mode: z.literal('github'), issue: IssueNumber, repository: z.string().refine(validRepository).optional(),
    localChecks: z.boolean().optional(),
    browserIssue: z.object({ number: IssueNumber, title: z.string().min(1).max(180), body: z.string().max(2400),
      state: z.enum(['open', 'closed']) }).strict().optional(),
  }).strict(),
  z.object({ mode: z.literal('custom'), report: Report }).strict(),
]);
export const Question = z.object({ question: z.string().trim().min(2).max(500) }).strict();
export type Exchange = { question: string; answer: string; sources: string[]; engine: 'ai' | 'local' | 'fallback' };
export const Resolution = z.object({
  verdict: Verdict,
  summary: z.string().trim().min(12).max(440),
  sources: z.array(z.string().regex(/^(issue|pr|compare):[\w.:+-]+$/)).min(1).max(6),
  comment: z.string().trim().min(12).max(1000),
}).strict();
export const Review = z.object({
  supported: z.boolean(),
  note: z.string().trim().min(8).max(320),
}).strict();
export const Decision = z.object({ decision: z.enum(['approve', 'reject']), revision: z.string().uuid() }).strict();

const RecordCore = {
  id: z.string(), number: IssueNumber, title: z.string(), body: z.string(), url: z.string().url().nullable(),
};
export const IssueRecord = z.object({ ...RecordCore, state: z.enum(['open', 'closed']), labels: z.array(z.string()) });
export const PullRecord = z.object({ ...RecordCore, mergeSha: z.string().nullable(), mergedAt: z.string().nullable(), files: z.array(z.string()) });
export const ComparisonRecord = z.object({
  id: z.string(), title: z.string(), url: z.string().url().nullable(), pull: IssueNumber,
  tag: z.string(), containsFix: z.boolean().nullable(), detail: z.string(),
});
export const Evidence = z.union([IssueRecord, PullRecord, ComparisonRecord]);
export type Issue = z.infer<typeof IssueRecord>;
export type Pull = z.infer<typeof PullRecord>;
export type Comparison = z.infer<typeof ComparisonRecord>;
export type Evidence = z.infer<typeof Evidence>;
export type Resolution = z.infer<typeof Resolution>;
export type DeveloperBrief = {
  priority: 'High' | 'Medium' | 'Low' | 'Unknown';
  impact: string;
  checklist: string[];
  files: { path: string; pull: number }[];
};
export type Proposal = Resolution & { revision: string; label: string; evidence: Evidence[]; brief?: DeveloperBrief };
export type Status = 'queued' | 'running' | 'review' | 'complete' | 'applying' | 'applied' | 'rejected' | 'cancelled' | 'failed';
export type Timeline = { kind: 'system' | 'tool' | 'result' | 'model' | 'review' | 'action' | 'error'; title: string; detail: string; at: string; ms?: number; tokens?: number };
export type TestCase = { title: string; given: string; when: string; then: string; source: string };
export type TestPlan = { engine: 'ai' | 'sample' | 'local'; cases: TestCase[] };
export type Run = {
  browserSource?: boolean;
  testPlan?: TestPlan;
  repository?: string; localChecks?: boolean; writable?: boolean;
  report?: Report; chat?: Exchange[]; analysisFallback?: boolean;
  id: string; issue: number; mode: Mode; status: Status; createdAt: string; updatedAt: string;
  proposal: Proposal | null; events: Timeline[]; action: { label: string; url: string | null; at: string } | null;
};

export type RecentRun = Pick<Run, 'id' | 'mode' | 'status' | 'issue' | 'updatedAt' | 'repository'> & { title: string };

export const ToolInput = {
  read_issue: z.object({ issue: IssueNumber }).strict(),
  search_issues: z.object({ query: z.string().trim().min(3).max(100) }).strict(),
  read_pull: z.object({ pull: IssueNumber }).strict(),
  check_release: z.object({ pull: IssueNumber, tag: z.string().regex(/^v?\d[\w.+-]{0,39}$/) }).strict(),
  submit_triage: Resolution,
} as const;
export type ToolName = keyof typeof ToolInput;
export type ReadTool = Exclude<ToolName, 'submit_triage'>;
export const readTools = ['read_issue', 'search_issues', 'read_pull', 'check_release'] as const;
export const toolDescriptions: Record<ToolName, string> = {
  read_issue: 'Read a specific issue in the investigation repository. Start with the selected issue.',
  search_issues: 'Search earlier issues using symptom keywords. Refine the words if results are weak. The repository is preselected.',
  read_pull: 'Read a pull request referenced in evidence, including files changed and merge status.',
  check_release: 'Verify whether a merged pull request commit is included in an exact reported version tag.',
  submit_triage: 'Submit a draft verdict, concise evidence summary, cited source IDs, and a short draft reply. The user reviews it before any label is applied.',
};
