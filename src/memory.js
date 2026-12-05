// Vendored from github.com/Leftoff/leftoff src/hook/engine.js.
// This is the writer `leftoff save` uses, so the action and the CLI stay compatible.
// No dependencies. Node 18 or newer.

import fs from 'node:fs'
import path from 'node:path'

export const INIT_CMD = 'npx leftoff-ai'

export const DEFAULT_CONFIG = {
  sessionLimit: 8,
  decisionLimit: 15,
  contextBudget: 8000,
  stopNudge: true,
  compactNudge: true,
  autoSync: false,
}

export const BUDGETS = {
  briefLines: 100,
  nextLines: 40,
}

export const TEMPLATES = {
  brief: `# Project brief

Keep this under 100 lines. What the next session needs so it does not re-read the repo. No code samples.

<!-- leftoff:template -->

## What this is

(Fill in on the first session. One paragraph.)

## Stack

- (fill in)

## Layout

- (fill in)

## Conventions

- (fill in)

## Run

- (fill in)
`,
  decisions: `# Decisions

Newest first. Keep 15 full entries. Add one only when a choice would be costly to reverse. Heading starts with \`YYYY-MM-DD HH:mm\`, then bullets Decision, Why, Rejected.

<!-- leftoff:template -->
`,
  sessions: `# Sessions

Newest first. Keep 8 full entries. Heading starts with \`YYYY-MM-DD HH:mm\`, then bullets Did, Next, Files. No code, logs, or diffs. Older entries are summarized into \`.handoff/archive/\`.

<!-- leftoff:template -->
`,
  next: `# Next

Current plan only. Replace the Now list when it changes. Do not keep history here.

<!-- leftoff:template -->

## Now

- (nothing yet)

## Blocked

- (nothing)

## Don't redo

- (nothing)
`,
}

export function memoryPaths(root) {
  return {
    brief: path.join(root, '.handoff', 'BRIEF.md'),
    decisions: path.join(root, '.handoff', 'DECISIONS.md'),
    sessions: path.join(root, '.handoff', 'SESSIONS.md'),
    next: path.join(root, '.handoff', 'NEXT.md'),
  }
}

export function isInitialized(root) {
  return fs.existsSync(memoryPaths(root).next)
}

function normalize(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\s*$/, '')
}

export function isUntouched(text, template) {
  return normalize(text) === normalize(template)
}

export function formatStamp(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}

export function splitEntries(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const start = lines.findIndex((line) => /^## \d{4}-\d{2}-\d{2}\b/.test(line))
  if (start === -1) return { header: lines.join('\n'), entries: [] }
  const header = lines.slice(0, start).join('\n').trimEnd()
  const entries = []
  let current = []
  for (const line of lines.slice(start)) {
    if (/^## \d{4}-\d{2}-\d{2}\b/.test(line) && current.length) {
      entries.push(current.join('\n').trim())
      current = [line]
    } else {
      current.push(line)
    }
  }
  if (current.length) {
    const text = current.join('\n').trim()
    if (text.startsWith('## ')) entries.push(text)
  }
  return { header, entries }
}

function entryTime(entry) {
  const match = entry.match(/^##\s+(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?/)
  if (!match) return 0
  const stamp = Date.parse(`${match[1]}T${match[2] || '00'}:${match[3] || '00'}:00Z`)
  return Number.isFinite(stamp) ? stamp : 0
}

function joinDoc(header, entries) {
  const top = String(header || '').trim()
  if (!entries.length) return `${top}\n`
  return `${top}\n\n${entries.join('\n\n')}\n`
}

function stripTemplate(header) {
  return String(header || '')
    .replace(/\n?<!-- leftoff:template -->\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function summarizeSession(entry) {
  const title = entry.split('\n')[0].replace(/^##\s*/, '').trim()
  const did = entry.split('\n').map((line) => line.trim()).find((line) => line.startsWith('- Did:'))
  const rest = did ? did.replace(/^- Did:\s*/, '').trim() : ''
  const line = rest ? `${title} — ${rest}` : title
  return `- ${line}`.slice(0, 220)
}

export function summarizeDecision(entry) {
  const title = entry.split('\n')[0].replace(/^##\s*/, '').trim()
  const decision = entry.split('\n').map((line) => line.trim()).find((line) => line.startsWith('- Decision:'))
  const rest = decision ? decision.replace(/^- Decision:\s*/, '').trim() : ''
  const line = rest ? `${title} — ${rest}` : title
  return `- ${line}`.slice(0, 220)
}

function appendArchive(existing, title, lines) {
  const header = `# ${title}\n\nOne line each, oldest first. Not loaded into agent context.\n`
  const prior = String(existing || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.startsWith('- '))
  const added = lines.map((line) => (line.startsWith('- ') ? line : `- ${line}`))
  const capped = [...prior, ...added].slice(-200)
  return `${header}\n${capped.join('\n')}\n`
}

export function rotateDocument(markdown, { limit, summarize, archive = '', archiveTitle }) {
  const { header, entries } = splitEntries(markdown)
  const sorted = [...entries].sort((left, right) => entryTime(right) - entryTime(left))
  const orderChanged = sorted.some((entry, index) => entry !== entries[index])
  if (!orderChanged && sorted.length <= limit) {
    return { markdown, archive, changed: false, rotated: 0 }
  }
  const kept = sorted.slice(0, limit)
  const dropped = sorted.slice(limit)
  const nextMarkdown = joinDoc(stripTemplate(header), kept)
  const nextArchive = dropped.length
    ? appendArchive(archive, archiveTitle, [...dropped].reverse().map(summarize))
    : archive
  return { markdown: nextMarkdown, archive: nextArchive, changed: true, rotated: dropped.length }
}

export function replaceSection(markdown, heading, items) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const bullets = items.map((item) => {
    const text = String(item).trim()
    return text.startsWith('- ') ? text : `- ${text}`
  })
  const block = [heading, '', ...bullets]
  const index = lines.findIndex((line) => line.trim() === heading)
  let next
  if (index === -1) next = [...lines, '', ...block]
  else {
    let end = lines.length
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      if (lines[cursor].startsWith('## ')) {
        end = cursor
        break
      }
    }
    next = [...lines.slice(0, index), ...block, '', ...lines.slice(end)]
  }
  return `${next.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '')}\n`
}

export function readConfig(root) {
  const config = { ...DEFAULT_CONFIG }
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, '.handoff', 'config.json'), 'utf8'))
    for (const key of ['sessionLimit', 'decisionLimit', 'contextBudget']) {
      const value = Number(parsed[key])
      if (Number.isInteger(value) && value > 0 && value < 10000) config[key] = value
    }
    if (typeof parsed.stopNudge === 'boolean') config.stopNudge = parsed.stopNudge
    if (typeof parsed.compactNudge === 'boolean') config.compactNudge = parsed.compactNudge
    if (typeof parsed.autoSync === 'boolean') config.autoSync = parsed.autoSync
  } catch {
    // Missing or hand-edited config falls back to defaults.
  }
  return config
}

function readOrTemplate(file, template) {
  if (!fs.existsSync(file)) return template
  return fs.readFileSync(file, 'utf8')
}

function notInit() {
  const error = new Error(`No project memory here. Run \`${INIT_CMD} init\` first.`)
  error.code = 'NOT_INIT'
  throw error
}

function clipTitle(text) {
  const one = String(text || '').replace(/\s+/g, ' ').trim()
  if (!one) return 'Session'
  if (one.length <= 72) return one
  return `${one.slice(0, 71).trimEnd()}…`
}

function sessionEntry({ now, title, did, next, files, marker }) {
  const lines = [`## ${formatStamp(now)} — ${clipTitle(title || did)}`, '', `- Did: ${String(did).trim()}`]
  if (next?.length) lines.push(`- Next: ${next.join('; ')}`)
  if (files?.length) lines.push(`- Files: ${files.join(', ')}`)
  if (marker) lines.push('', String(marker).trim())
  return lines.join('\n')
}

function decisionEntry({ now, decision, why, rejected }) {
  const lines = [`## ${formatStamp(now)} — ${clipTitle(decision)}`, '', `- Decision: ${String(decision).trim()}`]
  if (why) lines.push(`- Why: ${String(why).trim()}`)
  if (rejected) lines.push(`- Rejected: ${String(rejected).trim()}`)
  return lines.join('\n')
}

function insertEntry(markdown, entry) {
  const { header, entries } = splitEntries(markdown)
  return joinDoc(stripTemplate(header), [entry, ...entries])
}

function writeRotated(file, archivePath, markdown, { limit, summarize, archiveTitle }) {
  const archive = fs.existsSync(archivePath) ? fs.readFileSync(archivePath, 'utf8') : ''
  const rotated = rotateDocument(markdown, { limit, summarize, archive, archiveTitle })
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  if (rotated.markdown !== current) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, rotated.markdown)
  }
  if (rotated.rotated && rotated.archive) {
    const archiveCurrent = fs.existsSync(archivePath) ? fs.readFileSync(archivePath, 'utf8') : ''
    if (rotated.archive !== archiveCurrent) {
      fs.mkdirSync(path.dirname(archivePath), { recursive: true })
      fs.writeFileSync(archivePath, rotated.archive)
    }
  }
  return rotated.rotated
}

export function tidyMemory(root) {
  if (!isInitialized(root)) notInit()
  const config = readConfig(root)
  const paths = memoryPaths(root)
  const notes = []
  const specs = [
    [paths.sessions, 'sessions.md', config.sessionLimit, summarizeSession, 'Archived sessions'],
    [paths.decisions, 'decisions.md', config.decisionLimit, summarizeDecision, 'Archived decisions'],
  ]
  for (const [file, archiveName, limit, summarize, title] of specs) {
    if (!fs.existsSync(file)) continue
    const before = fs.readFileSync(file, 'utf8')
    const rotated = writeRotated(file, path.join(root, '.handoff', 'archive', archiveName), before, {
      limit,
      summarize,
      archiveTitle: title,
    })
    if (rotated) notes.push(`rotated ${rotated} from ${path.basename(file)}`)
    else if (fs.readFileSync(file, 'utf8') !== before) notes.push(`reordered ${path.basename(file)}`)
  }
  return notes
}

export function applySave(root, opts = {}) {
  if (!isInitialized(root)) notInit()
  const now = opts.now instanceof Date ? opts.now : new Date()
  const did = typeof opts.did === 'string' ? opts.did.trim() : ''
  const decision = typeof opts.decision === 'string' ? opts.decision.trim() : ''
  const next = opts.next || []
  const blocked = opts.blocked || []
  const dont = opts.dont || []
  const files = opts.files || []
  if (!did && !decision && !next.length && !blocked.length && !dont.length) {
    const error = new Error('Pass --did, --next, or --decision.')
    error.code = 'USAGE'
    throw error
  }

  const config = readConfig(root)
  const paths = memoryPaths(root)
  const notes = []

  if (did) {
    const text = insertEntry(readOrTemplate(paths.sessions, TEMPLATES.sessions), sessionEntry({
      now,
      title: opts.title,
      did,
      next,
      files,
      marker: opts.marker,
    }))
    const rotated = writeRotated(paths.sessions, path.join(root, '.handoff', 'archive', 'sessions.md'), text, {
      limit: config.sessionLimit,
      summarize: summarizeSession,
      archiveTitle: 'Archived sessions',
    })
    notes.push('saved .handoff/SESSIONS.md')
    if (rotated) notes.push(`rotated ${rotated} older session ${rotated === 1 ? 'entry' : 'entries'}`)
  }

  if (decision) {
    const text = insertEntry(readOrTemplate(paths.decisions, TEMPLATES.decisions), decisionEntry({
      now,
      decision,
      why: opts.why,
      rejected: opts.rejected,
    }))
    const rotated = writeRotated(paths.decisions, path.join(root, '.handoff', 'archive', 'decisions.md'), text, {
      limit: config.decisionLimit,
      summarize: summarizeDecision,
      archiveTitle: 'Archived decisions',
    })
    notes.push('saved .handoff/DECISIONS.md')
    if (rotated) notes.push(`rotated ${rotated} older decision ${rotated === 1 ? 'entry' : 'entries'}`)
  }

  if (next.length || blocked.length || dont.length) {
    let text = stripTemplate(readOrTemplate(paths.next, TEMPLATES.next))
    if (!text.endsWith('\n')) text += '\n'
    if (next.length) text = replaceSection(text, '## Now', next)
    if (blocked.length) text = replaceSection(text, '## Blocked', blocked)
    if (dont.length) text = replaceSection(text, "## Don't redo", dont)
    fs.writeFileSync(paths.next, text)
    notes.push('updated .handoff/NEXT.md')
  }

  return { notes }
}
