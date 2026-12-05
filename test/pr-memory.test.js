import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { TEMPLATES } from '../src/memory.js'
import { main } from '../run.mjs'
import {
  SELF_MARKER,
  applyPullRequestMemory,
  commitHandoff,
  deterministicSummary,
  isMemoryUpdatePullRequest,
  loadPullRequestDetails,
  memoryHasPr,
  publishMemory,
  pullRequestFromEvent,
  pushRef,
  redactSecrets,
  summarizeWithModel,
} from '../src/pr-memory.js'

const NOW = new Date('2026-12-05T18:04:00Z')

const SAMPLE = {
  number: 42,
  title: 'Add refresh tokens',
  body: `Session cookies now rotate.\n\n## Next\n- Expire refresh tokens after 30 days\n- Document the cookie flags\n\nDecision: Store refresh tokens hashed\nWhy: A database leak should not reveal live tokens\nRejected: Plaintext tokens in the sessions table\n`,
  labels: ['auth', 'decision'],
  commits: ['Add the token table', 'Hash tokens before insert'],
  files: ['src/auth.js', 'src/tokens.js', 'test/auth.test.js'],
  merged: true,
  baseRef: 'main',
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-pr-'))
}

function remove(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function git(dir, args, env = {}) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } })
}

function seedRepo(dir) {
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.email', 'dev@example.com'])
  git(dir, ['config', 'user.name', 'Dev Example'])
  git(dir, ['config', 'core.autocrlf', 'false'])
  fs.mkdirSync(path.join(dir, '.handoff', 'state'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.handoff', 'BRIEF.md'), TEMPLATES.brief)
  fs.writeFileSync(path.join(dir, '.handoff', 'DECISIONS.md'), TEMPLATES.decisions)
  fs.writeFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), TEMPLATES.sessions)
  fs.writeFileSync(path.join(dir, '.handoff', 'NEXT.md'), TEMPLATES.next)
  fs.writeFileSync(path.join(dir, '.handoff', 'state', 'local.json'), '{"token":"do-not-commit"}\n')
  fs.writeFileSync(path.join(dir, '.gitignore'), '.handoff/state/\n')
  fs.writeFileSync(path.join(dir, 'README.md'), '# Sample\n')
  git(dir, ['add', 'README.md', '.gitignore', '.handoff'])
  git(dir, ['commit', '-m', 'init'])
}

function attachBare(dir) {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'leftoff-bare-'))
  git(bare, ['init', '--bare', '-b', 'main'])
  git(dir, ['remote', 'add', 'origin', bare])
  git(dir, ['push', 'origin', 'HEAD:main'])
  return bare
}

function capture(fn) {
  const lines = []
  const write = process.stdout.write
  process.stdout.write = (chunk) => {
    lines.push(String(chunk))
    return true
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      process.stdout.write = write
    })
    .then((result) => ({ result, out: lines.join('') }))
}

test('a merged pull request becomes a short session, plan, and decision', () => {
  const dir = tempDir()
  try {
    seedRepo(dir)
    const saved = applyPullRequestMemory(dir, SAMPLE, { now: NOW })
    assert.equal(saved.skipped, null)
    const sessions = fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8')
    const next = fs.readFileSync(path.join(dir, '.handoff', 'NEXT.md'), 'utf8')
    const decisions = fs.readFileSync(path.join(dir, '.handoff', 'DECISIONS.md'), 'utf8')
    assert.match(sessions, /^## 2026-12-05 18:04 — Add refresh tokens$/m)
    assert.match(sessions, /^- Did: Merged #42: Add refresh tokens\. Labels: auth, decision\. Commits: Add the token table; Hash tokens before insert\.$/m)
    assert.match(sessions, /^- Next: Expire refresh tokens after 30 days; Document the cookie flags$/m)
    assert.match(sessions, /^- Files: src\/auth\.js, src\/tokens\.js, test\/auth\.test\.js$/m)
    assert.match(sessions, /<!-- leftoff:pr:42 -->/)
    assert.match(next, /## Now\n\n- Expire refresh tokens after 30 days\n- Document the cookie flags\n/)
    assert.match(decisions, /^- Decision: Store refresh tokens hashed$/m)
    assert.match(decisions, /^- Why: A database leak should not reveal live tokens$/m)
    assert.match(decisions, /^- Rejected: Plaintext tokens in the sessions table$/m)
    assert.equal(sessions.split('\n').filter((line) => line.startsWith('## 20')).length, 1)
    const again = applyPullRequestMemory(dir, SAMPLE, { now: NOW })
    assert.equal(again.skipped, 'duplicate')
    assert.equal(fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8'), sessions)
  } finally {
    remove(dir)
  }
})

test('unchecked tasks beat a Next section, and secrets never land in the note', () => {
  const summary = deterministicSummary({
    number: 7,
    title: 'Ship login',
    body: '## Next\n- Ignore this\n\n- [ ] Rotate ghp_thisisatesttokenvalue\nDecision: Keep the ghp_thisisatesttokenvalue out of logs\n',
    labels: ['decision'],
    commits: [],
    files: [],
  })
  assert.deepEqual(summary.next, ['Rotate [redacted]'])
  assert.match(summary.decision.decision, /\[redacted\]/)
  assert.doesNotMatch(summary.decision.decision, /ghp_/)
  assert.equal(redactSecrets('bearer ghp_thisisatesttokenvalue', ['ghp_thisisatesttokenvalue']).includes('ghp_'), false)
})

test('old entries are trimmed and a re-run still sees an archived pull request', () => {
  const dir = tempDir()
  try {
    seedRepo(dir)
    const header = '# Sessions\n\nNewest first.\n'
    const entries = []
    for (let day = 1; day <= 8; day += 1) {
      const stamp = `2026-01-${String(day).padStart(2, '0')} 00:00`
      entries.push(`## ${stamp} — Day ${day}\n\n- Did: work ${day}`)
    }
    fs.writeFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), `${header}\n${entries.join('\n\n')}\n`)
    applyPullRequestMemory(dir, { ...SAMPLE, labels: [], body: '', commits: [], files: ['src/a.js'] }, { now: NOW })
    const sessions = fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8')
    assert.equal(sessions.split('\n').filter((line) => line.startsWith('## 20')).length, 8)
    assert.match(sessions, /<!-- leftoff:pr:42 -->/)
    assert.doesNotMatch(sessions, /Day 1/)
    const archive = fs.readFileSync(path.join(dir, '.handoff', 'archive', 'sessions.md'), 'utf8')
    assert.match(archive, /Day 1/)
    fs.writeFileSync(path.join(dir, '.handoff', 'archive', 'sessions.md'), `${archive}- 2026-12-05 18:04 — Add refresh tokens — Merged #42: already archived\n`)
    fs.writeFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), TEMPLATES.sessions)
    assert.equal(memoryHasPr(dir, 42), true)
    assert.equal(applyPullRequestMemory(dir, SAMPLE, { now: NOW }).skipped, 'duplicate')
  } finally {
    remove(dir)
  }
})

test('a memory update does not update memory again', () => {
  assert.equal(isMemoryUpdatePullRequest({ title: 'Add tokens', body: `Notes\n\n${SELF_MARKER}`, number: 9 }), true)
  assert.equal(isMemoryUpdatePullRequest({ title: 'Update Leftoff memory for #9', body: '', number: 10 }), true)
  assert.equal(isMemoryUpdatePullRequest({ title: 'Add tokens', body: '', headRef: 'leftoff-memory-9', number: 11 }), true)
  assert.equal(isMemoryUpdatePullRequest({
    title: 'Update notes',
    body: '',
    labels: [],
    files: ['.handoff/SESSIONS.md', '.handoff/NEXT.md'],
    authorEmail: 'support@leftoffai.com',
    number: 12,
  }), true)
  assert.equal(isMemoryUpdatePullRequest(SAMPLE), false)
  const dir = tempDir()
  try {
    seedRepo(dir)
    const before = fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8')
    const saved = applyPullRequestMemory(dir, { ...SAMPLE, body: SELF_MARKER, title: 'Update Leftoff memory for #42' }, { now: NOW })
    assert.equal(saved.skipped, 'self')
    assert.equal(fs.readFileSync(path.join(dir, '.handoff', 'SESSIONS.md'), 'utf8'), before)
  } finally {
    remove(dir)
  }
})

test('the opt-in model can replace the summary, and a failure does not reveal the key', async () => {
  const key = 'sk-supersecretkeyvalue'
  const ok = await summarizeWithModel(SAMPLE, {
    provider: 'openai',
    apiKey: key,
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/chat/completions')
      assert.equal(options.headers.authorization, `Bearer ${key}`)
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: '{"did":"Hashed refresh tokens shipped.","next":["Expire them after 30 days"]}' } }] }),
      }
    },
  })
  assert.equal(ok.did, 'Hashed refresh tokens shipped.')
  await assert.rejects(
    () => summarizeWithModel(SAMPLE, {
      provider: 'anthropic',
      apiKey: key,
      fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: key }) }),
    }),
    (error) => {
      assert.equal(error.status, 401)
      assert.equal(error.message.includes(key), false)
      return true
    },
  )
})

test('commits are authored as Leftoff and state stays untracked', () => {
  const dir = tempDir()
  const previousName = process.env.GIT_AUTHOR_NAME
  const previousEmail = process.env.GIT_AUTHOR_EMAIL
  process.env.GIT_AUTHOR_NAME = 'Matt Howard'
  process.env.GIT_AUTHOR_EMAIL = 'matt@example.com'
  try {
    seedRepo(dir)
    applyPullRequestMemory(dir, SAMPLE, { now: NOW })
    const committed = commitHandoff(dir, 'Update Leftoff memory for #42\n\n[skip ci]\n')
    assert.equal(committed.author, 'Leftoff <support@leftoffai.com>')
    const shown = git(dir, ['show', '--name-only', '--format=%an <%ae>%n%B', 'HEAD'])
    assert.match(shown, /^Leftoff <support@leftoffai\.com>/)
    assert.match(shown, /\[skip ci\]/)
    assert.match(shown, /\.handoff\/SESSIONS\.md/)
    assert.doesNotMatch(shown, /state\/local\.json/)
    assert.equal(git(dir, ['status', '--porcelain', '--', '.handoff/state']), '')
  } finally {
    if (previousName === undefined) delete process.env.GIT_AUTHOR_NAME
    else process.env.GIT_AUTHOR_NAME = previousName
    if (previousEmail === undefined) delete process.env.GIT_AUTHOR_EMAIL
    else process.env.GIT_AUTHOR_EMAIL = previousEmail
    remove(dir)
  }
})

test('auto mode opens a follow-up pull request when the base branch rejects the push', async () => {
  const dir = tempDir()
  const token = 'ghp_thisisatesttokenvalue'
  try {
    seedRepo(dir)
    const bare = attachBare(dir)
    const hook = path.join(bare, 'hooks', 'update')
    fs.writeFileSync(hook, `#!/bin/sh\nif [ "$1" = "refs/heads/main" ]; then\n  echo "protected ${token}" >&2\n  exit 1\nfi\nexit 0\n`)
    fs.chmodSync(hook, 0o755)
    applyPullRequestMemory(dir, SAMPLE, { now: NOW })
    let opened = null
    const published = await publishMemory({
      root: dir,
      mode: 'auto',
      message: 'Update Leftoff memory for #42\n\n[skip ci]\n',
      number: 42,
      baseRef: 'main',
      repository: 'Leftoff/leftoff',
      token,
      remote: 'origin',
      fetchImpl: async (url, options) => {
        opened = { url, body: JSON.parse(options.body), authorization: options.headers.authorization }
        return { ok: true, json: async () => ({ html_url: 'https://github.com/Leftoff/leftoff/pull/99', number: 99 }) }
      },
    })
    assert.equal(published.published, 'pull_request')
    assert.equal(published.url, 'https://github.com/Leftoff/leftoff/pull/99')
    assert.equal(opened.body.head, 'leftoff-memory-42')
    assert.equal(opened.body.base, 'main')
    assert.match(opened.body.body, new RegExp(SELF_MARKER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.equal(JSON.stringify(opened.body).includes(token), false)
    const remoteMain = git(bare, ['log', 'main', '--format=%s'])
    assert.doesNotMatch(remoteMain, /Leftoff memory/)
    const remoteBranch = git(bare, ['log', 'leftoff-memory-42', '--format=%an <%ae>'])
    assert.match(remoteBranch, /Leftoff <support@leftoffai\.com>/)
    const rejected = pushRef(dir, { remote: 'origin', ref: 'HEAD:main', token })
    assert.equal(rejected.pushed, false)
    assert.equal(rejected.rejected, true)
    assert.equal(rejected.stderr.includes(token), false)
    remove(bare)
  } finally {
    remove(dir)
  }
})

test('commit mode pushes to the base branch', async () => {
  const dir = tempDir()
  try {
    seedRepo(dir)
    const bare = attachBare(dir)
    applyPullRequestMemory(dir, { ...SAMPLE, labels: [], body: 'Landed the parser.\n', commits: [], files: [] }, { now: NOW })
    const published = await publishMemory({
      root: dir,
      mode: 'commit',
      message: 'Update Leftoff memory for #42\n\n[skip ci]\n',
      number: 42,
      baseRef: 'main',
      remote: 'origin',
    })
    assert.equal(published.published, 'commit')
    const log = git(bare, ['log', 'main', '--format=%an <%ae>%n%s'])
    assert.match(log, /Leftoff <support@leftoffai\.com>\nUpdate Leftoff memory for #42/)
    remove(bare)
  } finally {
    remove(dir)
  }
})

test('the action runner skips an unmerged pull request and records a merged one', async () => {
  const dir = tempDir()
  const eventPath = path.join(os.tmpdir(), `leftoff-event-${process.pid}.json`)
  try {
    seedRepo(dir)
    const bare = attachBare(dir)
    const event = {
      pull_request: {
        number: 42,
        title: SAMPLE.title,
        body: SAMPLE.body,
        merged: false,
        base: { ref: 'main' },
        labels: [{ name: 'auth' }, { name: 'decision' }],
      },
      commits: SAMPLE.commits,
      files: SAMPLE.files,
    }
    fs.writeFileSync(eventPath, JSON.stringify(event))
    const env = {
      ...process.env,
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_WORKSPACE: dir,
      LEFTOFF_MODE: 'commit',
      LEFTOFF_BASE_REF: 'main',
      LEFTOFF_REMOTE: 'origin',
      LEFTOFF_TOKEN: '',
      LEFTOFF_MODEL_KEY: '',
    }
    const skipped = await capture(() => main(env, async () => {
      throw new Error('network')
    }))
    assert.match(skipped.out, /not merged/)
    assert.equal(git(dir, ['status', '--porcelain']), '')
    event.pull_request.merged = true
    fs.writeFileSync(eventPath, JSON.stringify(event))
    const ran = await capture(() => main(env, async () => {
      throw new Error('network should not be called')
    }))
    assert.match(ran.out, /Pushed the memory commit/)
    assert.match(git(bare, ['log', '-1', '--format=%an <%ae>']), /Leftoff <support@leftoffai\.com>/)
    const twice = await capture(() => main(env, async () => {
      throw new Error('network')
    }))
    assert.match(twice.out, /already in the Leftoff memory/)
    remove(bare)
  } finally {
    fs.rmSync(eventPath, { force: true })
    remove(dir)
  }
})

test('missing project memory fails, and GitHub file lookup falls back without the token in the error', async () => {
  const dir = tempDir()
  try {
    git(dir, ['init', '-b', 'main'])
    assert.throws(() => applyPullRequestMemory(dir, SAMPLE, { now: NOW }), /leftoff-ai init/)
    const token = 'github_pat_thisisatesttokenvalue'
    const loaded = await loadPullRequestDetails({ number: 42, title: 'Add refresh tokens', body: '' }, {
      token,
      repository: 'Leftoff/leftoff',
      fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ message: token }) }),
    })
    assert.match(loaded.detailError, /HTTP 403/)
    assert.equal(loaded.detailError.includes(token), false)
    const event = pullRequestFromEvent({
      pull_request: { number: 3, title: 'Fix', body: null, merged: true, base: { ref: 'trunk' }, labels: [{ name: 'bug' }] },
    })
    assert.equal(event.baseRef, 'trunk')
    assert.deepEqual(event.labels, ['bug'])
    assert.equal(event.body, '')
  } finally {
    remove(dir)
  }
})

test('the action metadata does not require a model key', () => {
  const yml = fs.readFileSync(path.join(import.meta.dirname, '..', 'action.yml'), 'utf8')
  assert.match(yml, /name: Leftoff Memory Updater/)
  assert.match(yml, /model-key:[\s\S]*required: false/)
  assert.match(yml, /using: composite/)
  assert.doesNotMatch(yml, /uses: \.\//)
  const readme = fs.readFileSync(path.join(import.meta.dirname, '..', 'README.md'), 'utf8')
  assert.match(readme, /Leftoff\/leftoff-action@v1/)
  assert.match(readme, /pull_request:\n\s+types: \[closed\]/)
  assert.match(readme, /merged == true/)
  assert.equal(fs.existsSync(path.join(import.meta.dirname, '..', '.github')), false)
})
