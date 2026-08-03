// Turns the model's structured output into a GitHub review: inline comments for
// findings that anchor to a diff line, and a summary body that carries the prose
// overview plus any finding that couldn't be anchored (so nothing is lost).

import { anchorKey, type ParsedDiff, type Side } from './diff'

export interface Finding {
  path: string
  line: number
  side: Side
  // The model's verbatim echo of the anchored line's source text. Used to detect
  // (and correct) a mis-cited line number before the comment is posted.
  lineContent?: string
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
    const lineContent = typeof r.line_content === 'string' ? r.line_content : undefined
    findings.push({ path, line, side, lineContent, severity, body })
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
// anchors here is what keeps the atomic createReview call from 422-ing, and
// checking each finding's echoed line text is what keeps a model that mis-cites
// a line number (the observed 2–3-lines-above drift) from posting on the wrong
// line: the anchor is corrected to the nearest matching line, or the finding is
// folded into the summary when no nearby line matches.
export function partitionFindings(findings: Finding[], diff: ParsedDiff): Partitioned {
  const comments: ReviewComment[] = []
  const overflow: Finding[] = []
  for (const f of findings) {
    const file = diff.anchors.get(f.path)
    const line = file ? resolveLine(f, file) : undefined
    if (line !== undefined) {
      comments.push({ path: f.path, line, side: f.side, body: commentBody(f) })
    } else {
      overflow.push(f)
    }
  }
  return { comments, overflow }
}

// How far (in lines, either direction) a drifted anchor may be corrected.
const SNAP_WINDOW = 5

// The model may echo the line with our "  123 │ " prefix still attached; strip
// it, then compare ignoring surrounding whitespace.
function normalizeEcho(text: string): string {
  return text.replace(/^\s*\d*\s*│\s?/, '').trim()
}

// Resolves the line a finding should anchor to. Without a usable line_content
// echo this is the old behavior: the cited line if it's a valid anchor. With
// one, the echo must match the cited line's text; otherwise the nearest line
// within SNAP_WINDOW whose text matches wins (ties break to the line below,
// since the observed drift cites above the real target), and no match at all
// means the location can't be trusted — return undefined to fold the finding
// into the summary rather than post it on the wrong line.
function resolveLine(f: Finding, file: Map<string, string>): number | undefined {
  const cited = file.get(anchorKey(f.side, f.line))
  const want = f.lineContent === undefined ? '' : normalizeEcho(f.lineContent)
  if (!want) return cited !== undefined ? f.line : undefined
  if (cited !== undefined && cited.trim() === want) return f.line
  for (let d = 1; d <= SNAP_WINDOW; d++) {
    for (const candidate of [f.line + d, f.line - d]) {
      const text = file.get(anchorKey(f.side, candidate))
      if (text !== undefined && text.trim() === want) return candidate
    }
  }
  return undefined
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
