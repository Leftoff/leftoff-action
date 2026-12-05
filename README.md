# Leftoff Memory Updater

When a pull request merges, this action updates the repo's [Leftoff](https://leftoffai.com) memory. The next session, in Claude Code, Cursor / Grok Build, or another tool, reads `.handoff/` and picks up where the team left off.

The CLI and the file format live in [github.com/Leftoff/leftoff](https://github.com/Leftoff/leftoff). This repository is only the action. The writer in `src/memory.js` is the same code `leftoff save` uses, vendored so the action runs with Node and nothing to install.

No model API key. A key is optional, and the action never prints it. Commits are authored as `Leftoff <support@leftoffai.com>`.

## Install

Run `npx leftoff-ai init` once, commit `.handoff`, then add `.github/workflows/leftoff.yml` in the project repo (not in this action repo):

```yaml
name: Leftoff

on:
  pull_request:
    types: [closed]

permissions:
  contents: write
  pull-requests: write

jobs:
  memory:
    if: github.event.pull_request.merged == true
    runs-on: ubuntu-latest
    steps:
      - uses: Leftoff/leftoff-action@v1
```

Closed pull requests that were not merged are ignored. Pin `@v1` after that tag exists. The default `mode` is `auto`: push the memory commit to the base branch, or open a follow-up pull request when that branch rejects the push. Set `mode: pull_request` to always open the follow-up, or `mode: commit` to fail instead.

The workflow token needs `contents: write`. Opening a follow-up pull request also needs `pull-requests: write`.

## Inputs

| Input | Default | Purpose |
| --- | --- | --- |
| `token` | `github.token` | Push the commit or open the follow-up pull request. |
| `mode` | `auto` | `auto`, `commit`, or `pull_request`. |
| `model-key` | empty | Optional model API key. Leave empty for the deterministic summary. Not logged. |
| `model-provider` | `openai` | `openai` or `anthropic`. Used only when `model-key` is set. |
| `model-name` | empty | Model id. Defaults to `gpt-4o-mini` or `claude-3-5-haiku-latest`. |

Pass a model key only as a GitHub Actions secret:

```yaml
- uses: Leftoff/leftoff-action@v1
  with:
    model-key: ${{ secrets.OPENAI_API_KEY }}
    model-provider: openai
```

If the model call fails, the action keeps the deterministic summary and logs the HTTP status.

## What it writes

With no model key, the note comes from the title, body, labels, commit subjects, and changed files.

- `SESSIONS.md` gets one entry. The heading is UTC `YYYY-MM-DD HH:mm`, the same shape as `leftoff save`.
- `NEXT.md` replaces `## Now` with unchecked tasks, or with bullets under a Next heading. If the body has neither, Now is one line pointing at the merged pull request.
- `DECISIONS.md` changes only when a label is `decision` or the body has a `Decision:` line.
- Entries past the caps in `.handoff/config.json` (8 sessions and 15 decisions by default) are summarized into `.handoff/archive/`.
- `.handoff/state/` stays gitignored.

A second run for the same pull request does nothing. The entry contains `<!-- leftoff:pr:N -->`, and an archived line still contains `Merged #N`. The follow-up pull request is titled `Update Leftoff memory for #N` and its body contains `<!-- leftoff-memory-update -->`, so merging it does not write another entry. Run this on `pull_request` closed only. Do not also run it on `push`.

## Demo

Pull request 42, "Add refresh tokens", labels `auth` and `decision`, two commits, and a Next list. No model key. Against a fresh `npx leftoff-ai init`:

```diff
diff --git a/.handoff/DECISIONS.md b/.handoff/DECISIONS.md
--- a/.handoff/DECISIONS.md
+++ b/.handoff/DECISIONS.md
@@ -2,4 +2,8 @@

 Newest first. Keep 15 full entries. Add one only when a choice would be costly to reverse. Heading starts with `YYYY-MM-DD HH:mm`, then bullets Decision, Why, Rejected.

-<!-- leftoff:template -->
+## 2026-12-05 18:04 — Store refresh tokens hashed
+
+- Decision: Store refresh tokens hashed
+- Why: A database leak should not reveal live tokens
+- Rejected: Plaintext tokens in the sessions table
diff --git a/.handoff/NEXT.md b/.handoff/NEXT.md
--- a/.handoff/NEXT.md
+++ b/.handoff/NEXT.md
@@ -2,11 +2,10 @@

 Current plan only. Replace the Now list when it changes. Do not keep history here.

-<!-- leftoff:template -->
-
 ## Now

-- (nothing yet)
+- Expire refresh tokens after 30 days
+- Document the cookie flags

 ## Blocked
diff --git a/.handoff/SESSIONS.md b/.handoff/SESSIONS.md
--- a/.handoff/SESSIONS.md
+++ b/.handoff/SESSIONS.md
@@ -2,4 +2,10 @@

 Newest first. Keep 8 full entries. Heading starts with `YYYY-MM-DD HH:mm`, then bullets Did, Next, Files. No code, logs, or diffs. Older entries are summarized into `.handoff/archive/`.

-<!-- leftoff:template -->
+## 2026-12-05 18:04 — Add refresh tokens
+
+- Did: Merged #42: Add refresh tokens. Labels: auth, decision. Commits: Add the token table; Hash tokens before insert.
+- Next: Expire refresh tokens after 30 days; Document the cookie flags
+- Files: src/auth.js, src/tokens.js, test/auth.test.js
+
+<!-- leftoff:pr:42 -->
```

The same diff is in [demo.md](demo.md).

## Develop

Node 18 or newer. No install.

```bash
npm test
```

Leftoff is at [leftoffai.com](https://leftoffai.com). The CLI is [github.com/Leftoff/leftoff](https://github.com/Leftoff/leftoff).

## License

MIT. Copyright Leftoff.
