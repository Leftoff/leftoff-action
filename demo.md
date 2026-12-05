# Sample merged pull request

No model key. The pull request is:

| Field | Value |
| --- | --- |
| Number | 42 |
| Title | Add refresh tokens |
| Labels | `auth`, `decision` |
| Commits | Add the token table; Hash tokens before insert |
| Files | `src/auth.js`, `src/tokens.js`, `test/auth.test.js` |
| Body | A `## Next` list, plus `Decision:`, `Why:`, and `Rejected:` lines |

`npx leftoff-ai init` had already created the memory files, still on the template. The action writes this diff. Times are UTC.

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

Running the action again for pull request 42 changes nothing. The comment is how the action recognizes its own note. Merging the follow-up pull request does not add a second copy: that pull request is titled `Update Leftoff memory for #42` and its body contains `<!-- leftoff-memory-update -->`.
