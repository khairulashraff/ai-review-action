// Turns the model's structured output into a GitHub review: inline comments for
// findings that anchor to a diff line, and a summary body that carries the prose
// overview plus any finding that couldn't be anchored (so nothing is lost).

import { anchorKey, type ParsedDiff, type Side } from './diff'

export interface Finding {
  path: string
  line: number
  side: Side
  severity?: string
  body: string
}

export interface ReviewComment {
  path: string
  line: number
  side: Side
  body: string
}

export interface ReviewOutput {
  summary: string
  findings: Finding[]
}

// The model is asked to return one JSON object. It may wrap it in a ```json fence
// or surround it with stray prose; pull out the object rather than trusting the
// whole response to be clean JSON. Returns null when nothing parses — the caller
// then falls back to posting the raw text as a plain summary comment.
export function parseReviewOutput(text: string): ReviewOutput | null {
  const candidate = extractJsonObject(text)
  if (!candidate) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(candidate)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null

  const obj = parsed as Record<string, unknown>
  const summary = typeof obj.summary === 'string' ? obj.summary : ''
  const rawFindings = Array.isArray(obj.findings) ? obj.findings : []

  const findings: Finding[] = []
  for (const f of rawFindings) {
    if (typeof f !== 'object' || f === null) continue
    const r = f as Record<string, unknown>
    const path = typeof r.path === 'string' ? r.path : undefined
    const line = typeof r.line === 'number' ? r.line : Number(r.line)
    const body = typeof r.body === 'string' ? r.body : undefined
    if (!path || !Number.isInteger(line) || line <= 0 || !body) continue
    const side: Side = r.side === 'LEFT' ? 'LEFT' : 'RIGHT'
    const severity = typeof r.severity === 'string' ? r.severity : undefined
    findings.push({ path, line, side, severity, body })
  }

  // A response with neither a summary nor any usable finding isn't structured
  // output — signal failure so the caller can fall back to the raw text.
  if (!summary && findings.length === 0) return null
  return { summary, findings }
}

function extractJsonObject(text: string): string | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  let lastFence: string | undefined
  while ((match = fenced.exec(text)) !== null) {
    const inner = match[1].trim()
    if (inner.startsWith('{')) lastFence = inner
  }
  if (lastFence) return lastFence

  // No usable fence — take the outermost {...} span.
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start !== -1 && end > start) return text.slice(start, end + 1)
  return undefined
}

export interface Partitioned {
  comments: ReviewComment[]
  overflow: Finding[]
}

// Splits findings into those that anchor to a real diff line (inline comments)
// and those that don't (folded into the summary). Guarding against invalid
// anchors here is what keeps the atomic createReview call from 422-ing.
export function partitionFindings(findings: Finding[], diff: ParsedDiff): Partitioned {
  const comments: ReviewComment[] = []
  const overflow: Finding[] = []
  for (const f of findings) {
    const set = diff.anchors.get(f.path)
    if (set && set.has(anchorKey(f.side, f.line))) {
      comments.push({ path: f.path, line: f.line, side: f.side, body: commentBody(f) })
    } else {
      overflow.push(f)
    }
  }
  return { comments, overflow }
}

function commentBody(f: Finding): string {
  return f.severity ? `**${f.severity}** — ${f.body}` : f.body
}

// Builds the review's summary body: the model's overview, then any finding that
// couldn't be anchored, rendered with its `path:line` so a human can still find it.
export function buildSummaryBody(summary: string, overflow: Finding[]): string {
  const parts: string[] = []
  if (summary.trim()) parts.push(summary.trim())
  if (overflow.length > 0) {
    const items = overflow
      .map((f) => {
        const sev = f.severity ? `**${f.severity}** ` : ''
        return `- ${sev}\`${f.path}:${f.line}\` — ${f.body}`
      })
      .join('\n')
    parts.push(`#### Additional findings (outside the diff)\n\n${items}`)
  }
  return parts.join('\n\n').trim()
}
