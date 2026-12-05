// Turn a merged pull request into a Leftoff memory update. Same files as `leftoff save`.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { applySave } from './memory.js'

export const MEMORY_AUTHOR = { name: 'Leftoff', email: 'support@leftoffai.com' }
export const SELF_MARKER = '<!-- leftoff-memory-update -->'

export function prMarker(number) {
  return `<!-- leftoff:pr:${number} -->`
}

export function redactSecrets(text, secrets = []) {
  let out = String(text || '')
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 6) out = out.split(secret).join('[redacted]')
  }
  return out
    .replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, '[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{8,}\b/g, '[redacted]')
    .replace(/\bghp_[A-Za-z0-9]{8,}\b/g, '[redacted]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, '[redacted]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]')
    .replace(/bearer\s+[A-Za-z0-9._~+/-]{8,}/gi, 'bearer [redacted]')
}

export function clip(text, max) {
  const one = redactSecrets(String(text || '').replace(/\s+/g, ' ').trim())
  if (!one) return ''
  if (one.length <= max) return one
  return `${one.slice(0, max - 1).trimEnd()}…`
}

function labelsOf(pr) {
  return (pr.labels || []).map((label) => (typeof label === 'string' ? label : label?.name || '')).map((label) => label.trim()).filter(Boolean)
}

function commitLines(pr) {
  return (pr.commits || [])
    .map((commit) => (typeof commit === 'string' ? commit : commit?.commit?.message || commit?.message || ''))
    .map((message) => message.split('\n')[0].trim())
    .filter((line) => line && !/^merge\b/i.test(line))
    .slice(0, 5)
    .map((line) => clip(line, 80))
}

function filePaths(pr) {
  return (pr.files || [])
    .map((file) => (typeof file === 'string' ? file : file?.filename || ''))
    .map((file) => file.trim())
    .filter(Boolean)
}

export function pullRequestFromEvent(event) {
  const pr = event?.pull_request
  if (!pr || !pr.number) return null
  return {
    number: pr.number,
    title: pr.title || '',
    body: pr.body || '',
    merged: pr.merged === true,
    labels: labelsOf(pr),
    baseRef: pr.base?.ref || '',
    headRef: pr.head?.ref || '',
    authorEmail: pr.user?.email || '',
    commits: event.commits || pr.commits,
    files: event.files || pr.files,
  }
}

export function isMemoryUpdatePullRequest(pr) {
  const title = String(pr?.title || '')
  const body = String(pr?.body || '')
  if (body.includes(SELF_MARKER)) return true
  if (/^Update Leftoff memory for #\d+\b/.test(title)) return true
  if (String(pr?.headRef || '').startsWith('leftoff-memory-')) return true
  if (labelsOf(pr).some((label) => label.toLowerCase() === 'leftoff-memory')) return true
  const files = filePaths(pr)
  const onlyHandoff = files.length > 0 && files.every((file) => file === '.handoff' || file.startsWith('.handoff/'))
  const email = String(pr?.authorEmail || '').toLowerCase()
  return onlyHandoff && email === MEMORY_AUTHOR.email
}

function field(text, name) {
  const match = String(text || '').match(new RegExp(`^${name}:\\s*(.+)`, 'im'))
  return match ? match[1].trim() : ''
}

export function explicitNext(body) {
  const boxes = []
  for (const line of String(body || '').split('\n')) {
    const box = line.match(/^\s*[-*]\s+\[\s\]\s+(.+)/)
    if (box) boxes.push(box[1].trim())
  }
  if (boxes.length) return boxes.slice(0, 4).map((item) => clip(item, 160))
  const bullets = []
  let capture = false
  for (const line of String(body || '').split('\n')) {
    if (/^#{1,3}\s+next\b/i.test(line) || /^next:\s*$/i.test(line)) {
      capture = true
      continue
    }
    if (capture && /^#{1,3}\s+/.test(line)) break
    const named = line.match(/^next:\s+(.+)/i)
    if (named) bullets.push(named[1].trim())
    if (!capture) continue
    const bullet = line.match(/^\s*[-*]\s+(.+)/)
    if (bullet) bullets.push(bullet[1].trim())
  }
  return bullets.slice(0, 4).map((item) => clip(item, 160)).filter(Boolean)
}

export function explicitDecision(pr) {
  const labels = labelsOf(pr)
  const labeled = labels.some((label) => label.toLowerCase() === 'decision')
  const decision = field(pr.body, 'Decision')
  if (!labeled && !decision) return null
  return {
    decision: clip(decision || pr.title || 'Recorded from the merged pull request', 200),
    why: clip(field(pr.body, 'Why'), 200),
    rejected: clip(field(pr.body, 'Rejected'), 200),
  }
}

export function deterministicSummary(pr) {
  const number = Number(pr.number)
  const title = clip(pr.title || `Pull request #${number}`, 72) || `Pull request #${number}`
  const labels = labelsOf(pr).slice(0, 6)
  const commits = commitLines(pr)
  const files = filePaths(pr)
  const parts = [`Merged #${number}: ${title}.`]
  if (labels.length) parts.push(`Labels: ${labels.join(', ')}.`)
  if (commits.length) parts.push(`Commits: ${commits.join('; ')}.`)
  const shown = files.slice(0, 8)
  const fileLine = files.length > shown.length ? [...shown, `+${files.length - shown.length} more`] : shown
  const next = explicitNext(pr.body)
  return {
    title,
    did: clip(parts.join(' '), 420),
    next: next.length ? next : [`Pick up after #${number}: ${title}`],
    files: fileLine,
    decision: explicitDecision(pr),
    marker: prMarker(number),
  }
}

export function memoryHasPr(root, number) {
  const needles = [prMarker(number), `Merged #${number}:`]
  for (const rel of ['.handoff/SESSIONS.md', '.handoff/archive/sessions.md']) {
    const file = path.join(root, rel)
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, 'utf8')
    if (needles.some((needle) => text.includes(needle))) return true
  }
  return false
}

export function applyPullRequestMemory(root, pr, { now = new Date(), summaryOverride = null } = {}) {
  const number = Number(pr?.number)
  if (!Number.isInteger(number) || number <= 0) {
    const error = new Error('Pull request number is required.')
    error.code = 'USAGE'
    throw error
  }
  if (isMemoryUpdatePullRequest(pr)) return { skipped: 'self', notes: [] }
  if (memoryHasPr(root, number)) return { skipped: 'duplicate', notes: [] }
  const summary = deterministicSummary({ ...pr, number })
  if (summaryOverride?.did) summary.did = clip(summaryOverride.did, 420)
  if (Array.isArray(summaryOverride?.next) && summaryOverride.next.length) {
    const next = summaryOverride.next.map((item) => clip(item, 160)).filter(Boolean).slice(0, 4)
    if (next.length) summary.next = next
  }
  const saved = applySave(root, {
    now,
    title: summary.title,
    did: summary.did,
    next: summary.next,
    files: summary.files,
    marker: summary.marker,
    decision: summary.decision?.decision,
    why: summary.decision?.why,
    rejected: summary.decision?.rejected,
  })
  return { skipped: null, notes: saved.notes, summary }
}

function githubHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'user-agent': 'leftoff-action',
    'x-github-api-version': '2022-11-28',
  }
}

async function githubJson(url, { token, fetchImpl, method = 'GET', body }) {
  const response = await fetchImpl(url, {
    method,
    headers: githubHeaders(token),
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const error = new Error(`GitHub API ${method} failed (HTTP ${response.status}).`)
    error.status = response.status
    error.code = 'GITHUB'
    throw error
  }
  return response.json()
}

export async function loadPullRequestDetails(pr, { token, repository, fetchImpl = globalThis.fetch } = {}) {
  if (!token || !repository) return pr
  if (Array.isArray(pr.commits) && Array.isArray(pr.files)) return pr
  const base = `https://api.github.com/repos/${repository}/pulls/${pr.number}`
  try {
    const [commits, files] = await Promise.all([
      githubJson(`${base}/commits?per_page=100`, { token, fetchImpl }),
      githubJson(`${base}/files?per_page=100`, { token, fetchImpl }),
    ])
    return {
      ...pr,
      commits: Array.isArray(commits) ? commits.map((commit) => commit.commit?.message || '') : [],
      files: Array.isArray(files) ? files.map((file) => file.filename) : [],
    }
  } catch (error) {
    return { ...pr, detailError: error.message || 'Could not read pull request commits.' }
  }
}

function extractJson(text) {
  const raw = String(text || '').trim()
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  return JSON.parse(fenced ? fenced[1] : raw)
}

export async function summarizeWithModel(pr, { provider = 'openai', apiKey, model = '', fetchImpl = globalThis.fetch } = {}) {
  if (!apiKey) return null
  const name = provider || 'openai'
  const payload = {
    title: pr.title,
    body: clip(pr.body, 2000),
    labels: labelsOf(pr),
    commits: commitLines(pr),
    files: filePaths(pr).slice(0, 30),
  }
  const instruction = 'Reply with JSON only: {"did":"one sentence under 280 characters","next":["up to 4 short steps"]}. No code, no secrets, no markdown fences.'
  let response
  if (name === 'anthropic') {
    response = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: model || 'claude-3-5-haiku-latest',
        max_tokens: 400,
        messages: [{ role: 'user', content: `${instruction}\n\n${JSON.stringify(payload)}` }],
      }),
      signal: AbortSignal.timeout(15000),
    })
  } else if (name === 'openai') {
    response = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: model || 'gpt-4o-mini',
        temperature: 0,
        messages: [
          { role: 'system', content: instruction },
          { role: 'user', content: JSON.stringify(payload) },
        ],
      }),
      signal: AbortSignal.timeout(15000),
    })
  } else {
    const error = new Error(`Unknown model provider "${name}". Use openai or anthropic.`)
    error.code = 'MODEL'
    throw error
  }
  if (!response.ok) {
    const error = new Error(`Model summary failed (${name}, HTTP ${response.status}). Using the deterministic summary.`)
    error.code = 'MODEL'
    error.status = response.status
    throw error
  }
  const data = await response.json()
  const text = name === 'anthropic' ? data?.content?.map((part) => part.text || '').join('\n') : data?.choices?.[0]?.message?.content
  let parsed
  try {
    parsed = extractJson(text)
  } catch {
    const error = new Error(`Model summary failed (${name}, unreadable response). Using the deterministic summary.`)
    error.code = 'MODEL'
    throw error
  }
  return {
    did: typeof parsed.did === 'string' ? parsed.did : '',
    next: Array.isArray(parsed.next) ? parsed.next.filter((item) => typeof item === 'string') : [],
  }
}

function git(root, args, extraEnv = {}) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8') : String(error.stderr || error.message || '')
    const wrapped = new Error(stderr.trim() || 'git failed')
    wrapped.stderr = stderr
    wrapped.code = 'GIT'
    throw wrapped
  }
}

const AUTHOR_ENV = {
  GIT_AUTHOR_NAME: MEMORY_AUTHOR.name,
  GIT_AUTHOR_EMAIL: MEMORY_AUTHOR.email,
  GIT_COMMITTER_NAME: MEMORY_AUTHOR.name,
  GIT_COMMITTER_EMAIL: MEMORY_AUTHOR.email,
}

export function commitHandoff(root, message) {
  git(root, ['add', '--', '.handoff'])
  const status = git(root, ['status', '--porcelain', '--', '.handoff'])
  if (!status.trim()) return { committed: false }
  git(root, ['commit', '-m', message], AUTHOR_ENV)
  const author = git(root, ['log', '-1', '--format=%an <%ae>']).trim()
  const expected = `${MEMORY_AUTHOR.name} <${MEMORY_AUTHOR.email}>`
  if (author !== expected) {
    const error = new Error('Refusing to publish a memory commit that is not authored by Leftoff.')
    error.code = 'AUTHOR'
    throw error
  }
  return { committed: true, author }
}

function pushRejected(stderr) {
  return /protected|GH006|403|rejected|non-fast-forward|workflow scope|denied/i.test(stderr)
}

export function pushRef(root, { remote = 'origin', ref, token = '' } = {}) {
  let remoteUrl = remote
  try {
    remoteUrl = git(root, ['remote', 'get-url', remote]).trim()
  } catch {
    // A raw path or URL was passed as the remote name.
  }
  const extra = {}
  if (token && /^https?:\/\//i.test(remoteUrl)) {
    extra.GIT_CONFIG_COUNT = '1'
    extra.GIT_CONFIG_KEY_0 = 'http.extraheader'
    extra.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: bearer ${token}`
  }
  try {
    git(root, ['push', remote, ref], extra)
    return { pushed: true }
  } catch (error) {
    const stderr = redactSecrets(error.stderr || error.message, [token])
    return { pushed: false, rejected: pushRejected(stderr), stderr }
  }
}

export async function openFollowUpPullRequest({ token, repository, base, number, fetchImpl = globalThis.fetch }) {
  const head = `leftoff-memory-${number}`
  const data = await githubJson(`https://api.github.com/repos/${repository}/pulls`, {
    token,
    fetchImpl,
    method: 'POST',
    body: {
      title: `Update Leftoff memory for #${number}`,
      head,
      base,
      body: `Writes the Leftoff memory for #${number} into \`.handoff/\`.\n\n${SELF_MARKER}\n`,
    },
  })
  return { url: data.html_url || '', number: data.number }
}

export async function publishMemory({
  root,
  mode = 'auto',
  message,
  number,
  baseRef,
  repository = '',
  token = '',
  remote = 'origin',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!['auto', 'commit', 'pull_request'].includes(mode)) {
    const error = new Error('mode must be auto, commit, or pull_request.')
    error.code = 'USAGE'
    throw error
  }
  const committed = commitHandoff(root, message)
  if (!committed.committed) return { published: 'noop' }
  const branch = `leftoff-memory-${number}`
  const openPr = async () => {
    git(root, ['branch', '-f', branch, 'HEAD'])
    const pushed = pushRef(root, { remote, ref: `${branch}:${branch}`, token })
    if (!pushed.pushed) {
      const error = new Error(pushed.stderr || 'Could not push the memory branch.')
      error.code = 'PUSH'
      throw error
    }
    if (!repository || !token) return { published: 'pull_request', branch }
    const pr = await openFollowUpPullRequest({ token, repository, base: baseRef, number, fetchImpl })
    return { published: 'pull_request', branch, url: pr.url }
  }
  if (mode === 'pull_request') return openPr()
  const pushed = pushRef(root, { remote, ref: `HEAD:${baseRef}`, token })
  if (pushed.pushed) return { published: 'commit', author: committed.author }
  if (mode === 'commit' || !pushed.rejected) {
    const error = new Error(pushed.stderr || 'Could not push the memory commit. On a protected branch, set mode to pull_request.')
    error.code = 'PUSH'
    throw error
  }
  return openPr()
}
