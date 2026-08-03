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

// Assembles the full prompt: the review instructions, the PR coordinates, the
// line-numbered diff the agent navigates from, and the structured-output contract
// that lets findings be posted as inline comments.
export function buildReviewPrompt(
  template: string,
  annotatedDiff: string,
  meta: { owner: string; repo: string; prNumber: number },
): string {
  return (
    `${template}\n\n---\n\n` +
    `Repository: ${meta.owner}/${meta.repo}\n` +
    `Pull request: #${meta.prNumber}\n\n` +
    `Read and search the repository with your tools as needed to verify — file reads ` +
    `are prefixed with the same line numbers used here. Below is the pull request ` +
    `diff. Each changed line is prefixed with its line number in the new ` +
    `file (the RIGHT side) and a \` │ \` separator; removed lines have no number:\n\n` +
    '```\n' +
    annotatedDiff +
    '\n```\n\n' +
    OUTPUT_CONTRACT
  )
}

// Appended after the (user-overridable) template so structured output is enforced
// regardless of which instructions are in use.
const OUTPUT_CONTRACT = `## Output format

Respond with a single JSON object and nothing else, in a \`\`\`json code block:

\`\`\`json
{
  "summary": "Markdown overview, plus any 🔴 Bad or 🟡 Concern that is not tied to a specific changed line (raise it here, labelled with its severity). Empty string only if there is nothing to say.",
  "findings": [
    {
      "path": "src/foo.ts",
      "line": 42,
      "line_content": "const total = subtotal + tax",
      "side": "RIGHT",
      "severity": "🔴 Bad" ,
      "body": "What is wrong and how to fix it. Markdown."
    }
  ]
}
\`\`\`

Rules for findings:
- A finding becomes an inline comment on that exact line, so prefer a finding over
  mentioning the location in prose whenever the problem sits on a specific line
  (e.g. an unused symbol, an un-awaited async call, a wrong type).
- \`line\` MUST be a line number shown in the diff above — copy it verbatim from the
  number column (of the diff or a file read); never derive it by counting lines
  yourself. For an added or unchanged line use "side": "RIGHT" and its shown
  number; for a removed line use "side": "LEFT". A finding whose location is not
  in the diff must go in the \`summary\`, not in \`findings\`.
- \`line_content\` MUST be the source text of that exact line, copied verbatim
  (without the line number and \`│\` prefix). It is checked against the diff: if it
  doesn't match the cited \`line\`, the finding is re-anchored to the nearest
  matching line, or moved to the \`summary\` when no nearby line matches.
- \`severity\` is a short label such as "🔴 Bad" or "🟡 Concern".
- Only report actionable problems the pull request introduces. If there is nothing
  to flag, return an empty \`findings\` array and a brief \`summary\`.

Rules for the summary:
- Raise anything that isn't pinned to one changed line here: a merge-blocking
  🔴 Bad with no diff line (e.g. a required doc or file that was not added), a
  break in a caller elsewhere, or your overall verdict. Label each item with its
  severity, the same 🔴 Bad / 🟡 Concern you use in findings.
- Being off-diff does not lower severity. An unmet requirement is still a 🔴 Bad
  even though it can only live in the summary, never as an inline comment.`
