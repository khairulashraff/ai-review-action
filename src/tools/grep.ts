import { execFile } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { ToolResult } from '../shared/types'
import { register } from './registry'
import { withinWorkDir, globToRegex } from './filesystem'

const MAX_MATCHES = 100
const IGNORED_DIRS = new Set(['.git', 'node_modules'])

function cap(lines: string[]): string {
  if (lines.length <= MAX_MATCHES) return lines.join('\n') || '(no matches)'
  return lines.slice(0, MAX_MATCHES).join('\n') + `\n… (${lines.length - MAX_MATCHES} more matches; refine the pattern)`
}

// Primary path: ripgrep. Preinstalled on GitHub-hosted runners. Exit 0 = matches,
// 1 = no matches (not an error), >= 2 = real error.
function runRipgrep(
  pattern: string,
  searchPath: string,
  glob: string | undefined,
  workDir: string,
): Promise<{ ok: true; out: string } | { ok: false; err: string } | { missing: true }> {
  const args = [
    '--line-number',
    '--no-heading',
    '--color',
    'never',
    '--max-columns',
    '300',
    '--no-messages',
    '-S',
  ]
  if (glob) args.push('-g', glob)
  args.push('--', pattern, searchPath)

  return new Promise((resolve) => {
    execFile('rg', args, { cwd: workDir, maxBuffer: 10 * 1024 * 1024 }, (error, stdout) => {
      const code = (error as (Error & { code?: string | number }) | null)?.code
      if (code === 'ENOENT' || code === 127) return resolve({ missing: true })
      if (error && code !== 1) return resolve({ ok: false, err: error.message })
      resolve({ ok: true, out: stdout })
    })
  })
}

// Fallback for runners without ripgrep: walk the tree and test each line.
function jsGrep(
  pattern: string,
  absRoot: string,
  workDir: string,
  glob: string | undefined,
): ToolResult {
  let re: RegExp
  try {
    re = new RegExp(pattern)
  } catch (err) {
    return { ok: false, output: `ERROR: Invalid regular expression: ${String(err)}` }
  }
  const globRe = glob ? globToRegex(glob) : undefined
  const matches: string[] = []
  const walk = (dir: string): void => {
    if (matches.length > MAX_MATCHES) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (matches.length > MAX_MATCHES) return
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) walk(join(dir, entry.name))
        continue
      }
      const full = join(dir, entry.name)
      const rel = relative(workDir, full).replace(/\\/g, '/')
      if (globRe && !globRe.test(rel)) continue
      let content: string
      try {
        if (statSync(full).size > 512 * 1024) continue
        content = readFileSync(full, 'utf-8')
      } catch {
        continue
      }
      content.split('\n').forEach((line, i) => {
        if (re.test(line)) matches.push(`${rel}:${i + 1}:${line.slice(0, 300)}`)
      })
    }
  }
  try {
    walk(absRoot)
  } catch (err) {
    return { ok: false, output: `ERROR: Search failed: ${String(err)}` }
  }
  return { ok: true, output: cap(matches) }
}

register(
  {
    name: 'grep',
    description:
      'Search the repository for a regular expression. Returns matching lines as "path:line: text".',
    inputSchema: {
      pattern: { type: 'string', description: 'Regular expression to search for', required: true },
      path: {
        type: 'string',
        description: 'Path to search relative to the repository root (defaults to the root)',
        required: false,
      },
      glob: {
        type: 'string',
        description: 'Optional glob to restrict which files are searched (e.g. **/*.ts)',
        required: false,
      },
    },
  },
  async (args, ctx): Promise<ToolResult> => {
    const pattern = args.pattern as string
    const searchPath = (args.path as string | undefined) ?? '.'
    const glob = args.glob as string | undefined

    const absRoot = withinWorkDir(searchPath, ctx.workDir)
    if (!absRoot) return { ok: false, output: `ERROR: Path is outside the repository: ${searchPath}` }

    const rg = await runRipgrep(pattern, searchPath, glob, ctx.workDir)
    if ('missing' in rg) return jsGrep(pattern, absRoot, ctx.workDir, glob)
    if (!rg.ok) return { ok: false, output: `ERROR: grep failed: ${rg.err}` }
    return { ok: true, output: cap(rg.out.split('\n').filter((l) => l.length > 0)) }
  },
)
