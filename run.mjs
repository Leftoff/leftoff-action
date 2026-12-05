import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  applyPullRequestMemory,
  loadPullRequestDetails,
  publishMemory,
  pullRequestFromEvent,
  redactSecrets,
  summarizeWithModel,
} from './src/pr-memory.js'

function say(line) {
  process.stdout.write(`${line}\n`)
}

export async function main(env = process.env, fetchImpl = globalThis.fetch) {
  const eventPath = env.GITHUB_EVENT_PATH
  if (!eventPath || !fs.existsSync(eventPath)) {
    say('No GitHub pull_request event. Nothing to update.')
    return 0
  }
  const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'))
  const pr = pullRequestFromEvent(event)
  if (!pr) {
    say('This event is not a pull request.')
    return 0
  }
  if (!pr.merged) {
    say(`Pull request #${pr.number} is not merged. Skipping.`)
    return 0
  }
  const token = env.LEFTOFF_TOKEN || ''
  const repository = env.LEFTOFF_REPOSITORY || env.GITHUB_REPOSITORY || ''
  const detailed = await loadPullRequestDetails(pr, { token, repository, fetchImpl })
  if (detailed.detailError) say(redactSecrets(detailed.detailError, [token]))
  const modelKey = (env.LEFTOFF_MODEL_KEY || '').trim()
  let summaryOverride = null
  if (modelKey) {
    try {
      summaryOverride = await summarizeWithModel(detailed, {
        provider: env.LEFTOFF_MODEL_PROVIDER || 'openai',
        apiKey: modelKey,
        model: env.LEFTOFF_MODEL_NAME || '',
        fetchImpl,
      })
      say('Used the opt-in model summary.')
    } catch (error) {
      say(redactSecrets(error.message || 'Model summary failed. Using the deterministic summary.', [modelKey]))
    }
  }
  const root = env.GITHUB_WORKSPACE || process.cwd()
  const result = applyPullRequestMemory(root, detailed, { summaryOverride })
  if (result.skipped === 'self') {
    say('This pull request is a Leftoff memory update. Skipping so it does not loop.')
    return 0
  }
  if (result.skipped === 'duplicate') {
    say(`Pull request #${pr.number} is already in the Leftoff memory.`)
    return 0
  }
  for (const note of result.notes) say(note)
  const published = await publishMemory({
    root,
    mode: env.LEFTOFF_MODE || 'auto',
    message: `Update Leftoff memory for #${pr.number}\n\n[skip ci]\n`,
    number: pr.number,
    baseRef: env.LEFTOFF_BASE_REF || pr.baseRef || 'main',
    repository,
    token,
    remote: env.LEFTOFF_REMOTE || 'origin',
    fetchImpl,
  })
  if (published.published === 'noop') say('Memory files were already current.')
  else if (published.published === 'commit') say(`Pushed the memory commit to ${env.LEFTOFF_BASE_REF || pr.baseRef || 'main'}.`)
  else say(published.url ? `Opened ${published.url}` : `Pushed branch ${published.branch}.`)
  return 0
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (import.meta.url === entry) {
  main().then((code) => {
    process.exit(code)
  }).catch((error) => {
    const token = process.env.LEFTOFF_TOKEN || ''
    const key = process.env.LEFTOFF_MODEL_KEY || ''
    process.stderr.write(`${redactSecrets(error.message || 'Leftoff action failed.', [token, key])}\n`)
    process.exit(1)
  })
}
