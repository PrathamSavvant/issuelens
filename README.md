# IssueLens

**Did the fix ship in the version the user is running?**

Two people report that a CSV export stops at 100 rows. One is on a release from before the fix. The other is on a release that already includes it. Closing both reports as duplicates could hide a regression.

IssueLens helps GitHub maintainers make that call. It finds related issues, checks the pull request against the reported release tag, and shows the evidence behind a suggested label. A reviewer decides whether to apply it.

[Run the demo](#run-the-demo) · [Connect a model](#connect-a-model) · [Use a GitHub repository](#use-a-github-repository) · [How it works](#how-it-works)

![IssueLens reviewing sample issue 101. The release check confirms PR 58 shipped in v2.6.0, and the developer brief suggests how to reproduce the missing rows.](issuelens-demo.png)

## Run the demo

You need **Node.js 24 or later** and npm. Demo replay works without a model, API keys, or GitHub access.

**Windows quick start** — [Download the source ZIP](https://github.com/PrathamSavvant/issuelens/archive/refs/heads/main.zip), extract it and double-click `Start-IssueLens.cmd`. The first launch installs dependencies from the lockfile. The launcher builds the app, opens a local read-only demo and uses Qwen3 if already installed in Ollama. It can start Ollama locally. It never downloads a model or loads credentials from your project configuration. Leave the window open during the demo. Press Ctrl+C to stop.

**Other platforms or a configured server** — Run the following commands.

```sh
git clone https://github.com/PrathamSavvant/issuelens.git
cd issuelens
npm ci
npm run build
npm start
```

Open [localhost:4173](http://localhost:4173), keep **Demo replay** selected, and click **Investigate**. If you downloaded the source, start with `npm ci` in the extracted project folder.

### Compare three reports

Start with **#101**. Under **Evidence**, expand **PR #58 in v2.6.0**. Then investigate **#102** and compare the release checks.

| Sample report | Decisive evidence | Suggested label |
| --- | --- | --- |
| **#101** · 350 orders shown, 100 exported | The reported `v2.6.0` tag includes the fix for #41. The symptom has returned. | Possible regression |
| **#102** · 240 orders shown, 100 exported | The reporter is running `v2.3.0`, the same version affected by #41, before the fix shipped. | Likely duplicate |
| **#103** · “The dashboard is broken” | The report gives no version, affected view, or reproducible symptom. | Needs information |

Use **Copy brief** to hand off the suggested priority, manual checks, and up to three files from cited pull requests. Incomplete reports get follow-up questions instead. The draft reply is separate so you can edit it before posting. In replay, **Approve label** only changes the local demo.

### Explore the evidence and ask follow-up questions

1. Open **Evidence graph** on #101. Select the earlier issue, the merged PR, or the release check to inspect the underlying record. Suggested files come from cited PRs. They are leads for a developer to investigate.
2. Select **Ask about this** to prepare a question about the selected record, or open **Ask IssueLens** and type your own. Try “Which files should I inspect?” and click a citation in the answer to return to the graph.
3. Return to **Review** to approve or reject the label. Neither the graph nor chat can change a GitHub issue.

![Interactive evidence graph for the CSV export issue with the release check selected](issuelens-graph.png)

### Follow the investigation and check its evidence

The activity bar follows the investigation, evidence check, brief and reviewer decision. The trace shows the individual tool calls. Local checks and pasted reports follow a shorter path.

Expand **Evidence confidence** on the review. A **Strong** regression finding requires an earlier report, a referenced merged PR and a positive comparison for a version in the selected report. **Moderate** means there is partial supporting evidence. **Limited** covers missing details, local fallback or a report without corroboration. This rule-based rating describes the evidence available. Confirm the cause by reproducing the behavior.

### Plan regression tests

Open **Test cases** after an investigation. Select **Generate AI tests** on a live run, **Show sample tests** in replay or **Prepare local tests** for a local review. Each case describes the setup, action and expected result. Its source opens in the evidence graph. If the report lacks details, answer the follow-up questions and investigate again.

AI generation sends the selected report and evidence context to the configured model. The first request can take a few minutes. IssueLens validates source IDs and saves the plan with the run. Check the expected results before use. No tests are executed.

### Explore repository analytics

Investigate **#101** and **#102**, then open **Analytics**. Both cite **#41**, so it appears under recurring issues. Running #101 twice alone does not create a recurrence.

The dashboard groups this browser session’s investigations by GitHub repository, sample records or pasted reports for seven calendar days in UTC. It counts attempts, findings, priority, review status and proposed tests. It covers issues you investigated here, without scanning the entire repository.

![Session analytics for three sample investigations](issuelens-analytics.png)

### Save and reopen a review

Use **Export report** to download a Markdown file with the findings, evidence confidence, suggested checks, saved test cases, evidence, draft reply and label status. The export excludes chat history and the raw report body. Review the findings for sensitive details before sharing.

**History** shows up to 20 investigations from the last seven days in the current browser session. Search by title, issue number or repository to reopen a run with its chat. The Windows demo uses a separate local database and can pick another port if 4174 is busy.

### Analyze a pasted bug report

Choose **Custom issue** in the issue queue. Paste 8–3,000 characters and optionally add a title. For example, try this report.

> On v3.1.0 I opened an invoice and clicked Download PDF. The browser showed a blank page. I expected a PDF with all 12 invoice items.

Click **Analyze report**. Local checks look for a version, steps, an observed symptom and an expected result using simple patterns. Enable **Use live AI** before submitting to ask the configured model for an assessment, suggested priority and manual checks or questions. **Edit report** lets you add missing details and run it again.

Custom reports use only the submitted text. They do not search a repository or support label approval. Their graph separates the report from the assessment and suggested next steps.

> [!NOTE]
> Reports and conversations are saved with the run in SQLite. Remove sensitive information first. Replay and local checks use keyword-based answers. Live chat sends the question, evidence, brief and up to three recent exchanges to the configured model. Each run supports 20 questions. If a model fails or cites an unknown source, IssueLens labels the fallback as local. Valid source IDs alone do not guarantee a correct interpretation.

## Connect a model

Copy [`.env.example`](.env.example) to `.env` in the project root. Choose one provider, restart the app, then select **Live AI · sample records**. The model now chooses which tools to call against the same sample data. Its conclusions can vary.

| Provider | Settings in `.env` |
| --- | --- |
| OpenAI | Set `OPENAI_API_KEY`. Use `OPENAI_MODEL` to override the default model. |
| Groq | Set `GROQ_API_KEY` in the hosting service's environment settings. The default `GROQ_MODEL` is `openai/gpt-oss-120b`. Leave `OPENAI_API_KEY` unset. |
| Ollama | Leave `OPENAI_API_KEY` empty. Set `OLLAMA_URL=http://127.0.0.1:11434` and `OLLAMA_MODEL=qwen3`. Start Ollama with the model installed. |

The server checks OpenAI, Groq and Ollama in that order. Run one sample before a walkthrough to check the provider or give a local model time to load.

### Host the demo on Render

Create a **Web Service** from this repository's `main` branch. Choose **Docker**, leave **Root Directory** empty and use the included Dockerfile. Set the Groq variables above in Render and set `ENABLE_GITHUB_WRITES=false`. Leave GitHub credentials unset. Never put a key in the repository or a frontend variable.

Open the deployed URL in a private window, choose **Live AI · sample records**, select **#101** and click **Investigate**. Check the live trace for the earlier issue, linked pull request and release comparison. The expected result is **Possible regression** if the agent verifies PR #58 in `v2.6.0`. Replay uses scripted calls and cannot verify the hosted model.

Public visitors share the server's model quota. Each investigation uses several calls. Groq can return a rate limit error even during one investigation. IssueLens retries once for a short provider-specified delay within the run deadline. Render's free filesystem is temporary, so saved reviews can disappear after a restart or idle shutdown.

## Use a GitHub repository

### Try a public issue

1. Choose **GitHub issue** in the issue queue. On mobile, open the queue first.
2. Paste a repository like [pandas-dev/pandas](https://github.com/pandas-dev/pandas), select **Find issues** and pick a recent issue. You can also paste a direct [issue link](https://github.com/pandas-dev/pandas/issues/24734) or select **Try React #24502**. Pull requests are excluded.
3. Choose **Investigate**. Local checks read the issue and check for missing details. Enable **Use live AI** with a configured model to search related records and propose a label. Findings depend on the available evidence.

Leave `GITHUB_REPO` and `GITHUB_TOKEN` unset to accept public links. By default the browser requests the public issue list and a copy of the selected report directly from GitHub without sending credentials. The server retrieves its own copy for the investigation. If GitHub blocks the server or is temporarily unreachable, IssueLens marks the browser copy as unverified in the trace, review and export. Related searches, pull requests and release checks still depend on server access. If both connections fail, try again later.

For hosted deployments with shared API limits, optionally set `GITHUB_PUBLIC_TOKEN` in the host environment to a separate fine-grained token with **Public repositories (read-only)** and no additional permissions. Keep `ENABLE_GITHUB_WRITES=false`. This switches public reads to the server, which checks repository visibility before accessing issues. All visitors share the token's quota. Never expose a token in the frontend.

### Restrict access to one repository

1. Use `npm start` with `GITHUB_REPO=owner/repository` set in the project configuration. Use a dedicated demo repository for a public walkthrough.
2. For authenticated reads, set `GITHUB_TOKEN` to a fine-grained token scoped to that repository with read access to Issues, Pull requests, and Contents. Keep `ENABLE_GITHUB_WRITES=false` while testing.
3. Restart the server, choose **GitHub issue** and enter an issue number or a link from that repository. Links to other repositories are rejected. For live AI, a report with an exact version tag and an earlier issue linked to a merged fix makes a good first case.

> [!IMPORTANT]
> Live mode sends issue and pull request text to the configured model. The app uses anonymous browser sessions. Anyone who can access a write-enabled instance can approve a proposed label. Restrict access before enabling writes or connecting private data.

<details>
<summary><strong>Enable label approval on GitHub</strong></summary>

Give the token **Issues: Read and write**, set `ENABLE_GITHUB_WRITES=true`, and restart the server. Create these labels in the target repository first.

- `triage: duplicate`
- `triage: possible regression`
- `triage: needs information`
- `triage: new issue`

Approval applies the exact proposed label to the selected issue. The server rejects stale or repeated approvals and checks that the run was created with writes enabled for the same repository. If the label is already present, it records success without adding it again. IssueLens never posts the reply, edits code, or closes an issue.

</details>

## How it works

AI repository investigations and demo replay follow the workflow below. GitHub local checks use only the selected issue. Pasted reports use a separate analysis step without repository tools.

```mermaid
flowchart TD
    A[Select issue] --> B[Investigate with read-only tools]
    B --> C{Evidence supports the draft?}
    C -->|One retry| B
    C -->|Still unsupported| D[Stop for manual review]
    C -->|Yes| E[Show sources, draft reply and optional brief]
    E --> F{Reviewer decision}
    F -->|Reject| G[Leave issue unchanged]
    F -->|Approve with writes enabled| H[Apply proposed label]
```

The React interface streams progress from the Node.js API using Server-Sent Events. SQLite stores the trace, proposal, and decision so you can refresh during a review. LangGraph coordinates the investigation and evidence review within ten investigation turns and a 145-second deadline.

| Read-only MCP tool | What it checks |
| --- | --- |
| `read_issue` | The report, symptoms, labels, and reported version |
| `search_issues` | Earlier reports with matching keywords in the same repository |
| `read_pull` | Whether a linked pull request merged and which files changed |
| `check_release` | Whether the merge commit is an ancestor of the reported tag or the tag points to that commit |

**What the evidence can prove.** A possible regression requires the selected report, an earlier issue, the fix PR, and a positive comparison for the reported version. Zod validates the data shapes, and server checks reject citations the tools never returned. A release match establishes that the commit shipped. It cannot prove that the same code caused the new symptom. A cherry-picked fix can also have a different commit ID.

**What the brief can suggest.** The model can rank file paths returned by cited PRs and propose manual checks. IssueLens does not read file contents or run those checks. The brief has a 25-second budget within the run deadline. If it fails, the reviewed label and reply remain available.

## Development

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Node API with Vite middleware |
| `npm test` | Run the Node test suite, including MCP, evidence checks, cancellation, session isolation, and mocked GitHub writes |
| `npm run build` | Type-check the project and build the React app |
| `npm run mcp` | Expose the four read-only tools over standard input and output |

<details>
<summary><strong>Run with Docker</strong></summary>

```sh
docker build -t issuelens .
docker run --rm -p 127.0.0.1:4173:4173 -v investigator-data:/app/.data issuelens
```

For live mode, add `--env-file .env` before the final image name. Use a model endpoint reachable from inside the container. Run one instance with persistent storage to retain SQLite history.

</details>

### AI assistance

AI helped scaffold the interface, agent workflow, tools, and tests. Two failures shaped the review checks. A substring match confused `v2.6.0` with `v2.6.01`, and a local Qwen3 run treated a vague dashboard complaint as a duplicate. The server now checks complete version strings and requests more detail when the report lacks a concrete symptom.
