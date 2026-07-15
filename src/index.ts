import { readFileSync } from 'node:fs'
import * as core from '@actions/core'
import { OpenRouterAdapter } from './providers/openrouter'
import { GitHubClient } from './github/client'
import { get as getTool, execute as runTool } from './tools/registry'
import { resolveTemplate, buildReviewPrompt } from './reviewPrompt'
import { parseDiff } from './diff'
import { parseReviewOutput, partitionFindings, buildSummaryBody } from './review'
import type { ToolDefinition } from './shared/types'

// Read-only tool registrations (side effects).
import './tools/filesystem'
import './tools/grep'

// The review agent's whole capability surface — read and search the checked-out
// tree. No write, no execute. Kept explicit so nothing else can leak in.
const REVIEW_TOOLS = [
  'filesystem:read_file',
  'filesystem:list_dir',
  'filesystem:find_files',
  'grep',
]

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
  // Fork PRs withhold secrets, so the key input renders empty — skip gracefully
  // rather than failing. The workflow, not this action, gates trust.
  const openRouterKey = core.getInput('open_router_key')
  if (!openRouterKey) {
    core.info('No OpenRouter API key available — skipping review (expected on fork pull requests).')
    return
  }

  const model = core.getInput('model_id') || 'z-ai/glm-5.2'
  const maxIterations = Number(core.getInput('max_iterations') || '50')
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

  const workDir = process.env.GITHUB_WORKSPACE || process.cwd()
  core.info(`Reviewing ${owner}/${repo}#${prNumber} with model ${model} (workDir: ${workDir})`)

  const toolDefs = REVIEW_TOOLS.map(getTool).filter((t): t is ToolDefinition => t !== undefined)

  const client = new GitHubClient(token)
  const diff = await client.getDiff(owner, repo, prNumber)
  const parsed = parseDiff(diff)

  const template = resolveTemplate(workDir)
  const prompt = buildReviewPrompt(template, parsed.annotated, { owner, repo, prNumber })
  // Log the review instructions only — never the diff (large diffs would flood
  // the log). Retrievable by setting the ACTIONS_STEP_DEBUG secret to true.
  core.debug(`Review instructions sent to the model (diff omitted):\n${template}`)

  const adapter = new OpenRouterAdapter()
  const { text } = await adapter.agentRun(
    { apiKey: openRouterKey },
    model,
    prompt,
    toolDefs,
    (name, args) => runTool(name, args, { workDir }),
    maxIterations,
    undefined,
    (...parts: unknown[]) => core.info(parts.map(String).join(' ')),
  )

  const output = parseReviewOutput(text)

  // If the model didn't return parseable structured output, don't lose the
  // review — post whatever text came back as a plain summary comment.
  if (!output) {
    core.warning('Model output was not parseable structured JSON — posting it as a plain comment.')
    const review = text.trim() || '_The reviewer returned an empty response._'
    const { html_url } = await client.postComment(owner, repo, prNumber, review)
    core.info(`Posted review: ${html_url}`)
    return
  }

  const { comments, overflow } = partitionFindings(output.findings, parsed)
  const body =
    buildSummaryBody(output.summary, overflow) || '_No issues found._'
  core.info(
    `Review: ${comments.length} inline comment(s), ${overflow.length} folded into the summary.`,
  )

  const { html_url } = await client.createReview(owner, repo, prNumber, body, comments)
  core.info(`Posted review: ${html_url}`)
}

run().catch((err) => {
  core.setFailed(err instanceof Error ? err.message : String(err))
})
