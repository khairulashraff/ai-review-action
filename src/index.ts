import { readFileSync } from 'node:fs'
import * as core from '@actions/core'
import { OpenRouterAdapter } from './providers/openrouter'
import { GitHubClient } from './github/client'

interface RepoCoords {
  owner: string
  repo: string
}

function resolveRepo(): RepoCoords {
  const full = process.env.GITHUB_REPOSITORY ?? ''
  const [owner, repo] = full.split('/')
  if (!owner || !repo) {
    throw new Error(`Could not resolve owner/repo from GITHUB_REPOSITORY="${full}"`)
  }
  return { owner, repo }
}

// The consuming workflow owns *when* to run; we only need the PR number. Take it
// from the pr_number input if given, else from the triggering event payload —
// pull_request.number (a PR event) or issue.number (a comment on a PR).
function resolvePrNumber(): number | undefined {
  const input = core.getInput('pr_number')
  if (input) {
    const n = Number(input)
    if (Number.isInteger(n) && n > 0) return n
    core.warning(`Ignoring non-numeric pr_number input: "${input}"`)
  }

  const eventPath = process.env.GITHUB_EVENT_PATH
  if (!eventPath) return undefined
  try {
    const event = JSON.parse(readFileSync(eventPath, 'utf8')) as {
      pull_request?: { number?: number }
      issue?: { number?: number }
    }
    return event.pull_request?.number ?? event.issue?.number
  } catch (err) {
    core.warning(`Could not read event payload at ${eventPath}: ${String(err)}`)
    return undefined
  }
}

async function run(): Promise<void> {
  const openRouterKey = core.getInput('open_router_key', { required: true })
  const model = core.getInput('model_id') || 'z-ai/glm-5.2'
  const token = core.getInput('github_token') || process.env.GITHUB_TOKEN
  if (!token) throw new Error('No github_token provided and GITHUB_TOKEN is not set')

  const { owner, repo } = resolveRepo()
  const prNumber = resolvePrNumber()
  if (!prNumber) {
    throw new Error(
      'Could not resolve a pull request number from pr_number input or the event payload. ' +
        'Run this action on a pull_request event, or pass pr_number explicitly.',
    )
  }

  core.info(`Reviewing ${owner}/${repo}#${prNumber} with model ${model}`)

  // Slice 01 — walking skeleton: one model call, posted back to the PR. No diff,
  // no tools, no real review yet (slice 02).
  const adapter = new OpenRouterAdapter()
  const prompt =
    `You are an AI pull request reviewer connecting for the first time to the repository ` +
    `"${owner}/${repo}" (pull request #${prNumber}). In two short sentences, confirm you are ` +
    `connected and name the repository. Do not invent any review findings yet.`

  const text = await adapter.generate({ apiKey: openRouterKey }, model, prompt)

  const client = new GitHubClient(token)
  const { html_url } = await client.postComment(owner, repo, prNumber, text)
  core.info(`Posted comment: ${html_url}`)
}

run().catch((err) => {
  core.setFailed(err instanceof Error ? err.message : String(err))
})
