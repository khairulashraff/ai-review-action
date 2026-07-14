import { readFileSync } from 'node:fs'
import * as core from '@actions/core'
import { withinWorkDir } from './tools/filesystem'
import defaultReview from '../default-review.md'

export const DEFAULT_REVIEW = defaultReview

// Which review instructions to use, in precedence order:
//   prompt_file (path in the checkout) > prompt (inline) > built-in default.
export function resolveTemplate(workDir: string): string {
  const promptFile = core.getInput('prompt_file')
  if (promptFile) {
    const abs = withinWorkDir(promptFile, workDir)
    if (!abs) throw new Error(`prompt_file is outside the repository: ${promptFile}`)
    const content = readFileSync(abs, 'utf-8')
    core.info(`Review instructions: custom prompt_file "${promptFile}" (${content.length} chars).`)
    return content
  }
  const inline = core.getInput('prompt')
  if (inline) {
    core.info(`Review instructions: custom inline "prompt" input (${inline.length} chars).`)
    return inline
  }
  core.info('Review instructions: built-in default template (no prompt/prompt_file override given).')
  return DEFAULT_REVIEW
}

// Assembles the full prompt: the review instructions, the PR coordinates, and the
// unified diff as the anchor the agent navigates from.
export function buildReviewPrompt(
  template: string,
  diff: string,
  meta: { owner: string; repo: string; prNumber: number },
): string {
  return (
    `${template}\n\n---\n\n` +
    `Repository: ${meta.owner}/${meta.repo}\n` +
    `Pull request: #${meta.prNumber}\n\n` +
    `Read and search the repository with your tools as needed to verify. ` +
    `Here is the unified diff of the pull request:\n\n` +
    '```diff\n' +
    diff +
    '\n```\n\n' +
    `Write your review now.`
  )
}
