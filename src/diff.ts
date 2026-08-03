// Parses a unified diff (as returned by the GitHub "diff" media type) into two
// things the inline-review path needs:
//
//   1. `anchors` — the (path, line, side) positions an inline review comment may
//      attach to, each mapped to that line's source text. GitHub rejects (422)
//      any comment on a line that isn't part of a diff hunk, so we validate every
//      finding against this before posting; the stored text lets the finding's
//      echoed `line_content` be checked (and drifted anchors corrected).
//   2. `annotated` — the same hunks re-rendered with the real new-file line
//      number on each added/context line, so the model can cite an exact,
//      valid anchor instead of guessing a line number.

export type Side = 'LEFT' | 'RIGHT'

export interface ParsedDiff {
  // path -> ("RIGHT:123" / "LEFT:45" anchor key -> that line's source text).
  anchors: Map<string, Map<string, string>>
  // Line-numbered rendering of every hunk, grouped by file, for the prompt.
  annotated: string
}

export function anchorKey(side: Side, line: number): string {
  return `${side}:${line}`
}

function stripPrefix(p: string): string {
  // Diff paths look like `a/src/foo.ts` / `b/src/foo.ts`.
  if (p.startsWith('a/') || p.startsWith('b/')) return p.slice(2)
  return p
}

export function parseDiff(diff: string): ParsedDiff {
  const anchors = new Map<string, Map<string, string>>()
  const out: string[] = []

  const lines = diff.split('\n')
  let path: string | undefined
  let oldPath: string | undefined
  let newLine = 0
  let oldLine = 0

  const add = (side: Side, line: number, text: string) => {
    if (!path) return
    let map = anchors.get(path)
    if (!map) {
      map = new Map<string, string>()
      anchors.set(path, map)
    }
    map.set(anchorKey(side, line), text)
  }

  for (const raw of lines) {
    if (raw.startsWith('diff --git')) {
      path = undefined
      oldPath = undefined
      continue
    }
    if (raw.startsWith('--- ')) {
      const p = raw.slice(4).trim()
      oldPath = p === '/dev/null' ? undefined : stripPrefix(p)
      continue
    }
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim()
      // On a pure deletion the new side is /dev/null; fall back to the old path.
      path = p === '/dev/null' ? oldPath : stripPrefix(p)
      if (path) out.push(`\n### ${path}`)
      continue
    }

    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw)
    if (hunk) {
      oldLine = parseInt(hunk[1], 10)
      newLine = parseInt(hunk[2], 10)
      if (path) out.push(`@@${hunk[3] ? ` ${hunk[3].trim()}` : ''}`)
      continue
    }
    if (!path) continue

    if (raw.startsWith('+')) {
      add('RIGHT', newLine, raw.slice(1))
      out.push(`${String(newLine).padStart(6)} │ +${raw.slice(1)}`)
      newLine++
    } else if (raw.startsWith('-')) {
      add('LEFT', oldLine, raw.slice(1))
      out.push(`${' '.repeat(6)} │ -${raw.slice(1)}`)
      oldLine++
    } else if (raw.startsWith('\\')) {
      // "\ No newline at end of file" — carries no line, skip.
      continue
    } else if (raw === '') {
      // A blank *context* line is emitted as " " (space); a truly empty line is
      // a separator between hunks/files or the trailing split artifact — skip it
      // so it doesn't count as content and produce a bogus anchor.
      continue
    } else {
      // Context line (leading space, or a blank line inside a hunk).
      const text = raw.startsWith(' ') ? raw.slice(1) : raw
      add('RIGHT', newLine, text)
      add('LEFT', oldLine, text)
      out.push(`${String(newLine).padStart(6)} │  ${text}`)
      newLine++
      oldLine++
    }
  }

  return { anchors, annotated: out.join('\n').trim() }
}
