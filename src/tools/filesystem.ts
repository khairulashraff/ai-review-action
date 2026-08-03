import { readFileSync, readdirSync, statSync, realpathSync } from 'node:fs'
import { resolve, relative, join, isAbsolute } from 'node:path'
import type { ToolResult } from '../shared/types'
import { register } from './registry'

// Resolves `filePath` (relative to `workDir`) to an absolute path, or null if it
// escapes the working directory. Symlinks are resolved so a link inside workDir
// that points outside is rejected.
export function withinWorkDir(filePath: string, workDir: string): string | null {
  const abs = resolve(workDir, filePath)
  let real: string
  try {
    real = realpathSync(abs)
  } catch {
    real = abs
  }
  let realWorkDir: string
  try {
    realWorkDir = realpathSync(workDir)
  } catch {
    return null
  }
  const rel = relative(realWorkDir, real)
  // On Windows, relative() returns an absolute path when drives differ — escape.
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  return abs
}

// Read tools cap the size of any single file so one huge file can't blow the
// context window. The agent can still read large files in pieces via grep.
const MAX_READ_BYTES = 512 * 1024

export function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\x00')
    .replace(/\*/g, '[^/]*')
    .replace(/\x00/g, '.*')
    .replace(/\?/g, '[^/]')
  return new RegExp(`^${escaped}$`)
}

const IGNORED_DIRS = new Set(['.git', 'node_modules'])

function walkFiles(dir: string, root: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      results.push(...walkFiles(join(dir, entry.name), root))
    } else {
      results.push(relative(root, join(dir, entry.name)).replace(/\\/g, '/'))
    }
  }
  return results
}

register(
  {
    name: 'filesystem:read_file',
    description:
      'Read the contents of a file in the repository. Each output line is prefixed with ' +
      'its 1-based line number and a " │ " separator (the prefix is not part of the file). ' +
      'Cite these line numbers verbatim — never count lines yourself.',
    inputSchema: {
      path: { type: 'string', description: 'Path relative to the repository root', required: true },
    },
  },
  async (args, ctx): Promise<ToolResult> => {
    const filePath = args.path as string
    const abs = withinWorkDir(filePath, ctx.workDir)
    if (!abs) return { ok: false, output: `ERROR: Path is outside the repository: ${filePath}` }
    try {
      const { size } = statSync(abs)
      if (size > MAX_READ_BYTES) {
        return {
          ok: false,
          output: `ERROR: File too large to read whole (${size} bytes). Use grep to search it instead.`,
        }
      }
      // Same "  123 │ " format as the annotated diff in the prompt, so every line
      // number the model sees agrees and it never has to count lines itself —
      // miscounted anchors were how inline comments drifted off their target line.
      const numbered = readFileSync(abs, 'utf-8')
        .split('\n')
        .map((line, i) => `${String(i + 1).padStart(6)} │ ${line}`)
        .join('\n')
      return { ok: true, output: numbered }
    } catch (err) {
      return { ok: false, output: `ERROR: Could not read file: ${String(err)}` }
    }
  },
)

register(
  {
    name: 'filesystem:list_dir',
    description: 'List files and directories at a path',
    inputSchema: {
      path: {
        type: 'string',
        description: 'Path relative to the repository root (defaults to the root)',
        required: false,
      },
    },
  },
  async (args, ctx): Promise<ToolResult> => {
    const filePath = (args.path as string | undefined) ?? '.'
    const abs = withinWorkDir(filePath, ctx.workDir)
    if (!abs) return { ok: false, output: `ERROR: Path is outside the repository: ${filePath}` }
    try {
      const entries = readdirSync(abs, { withFileTypes: true })
      const listing = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).join('\n')
      return { ok: true, output: listing }
    } catch (err) {
      return { ok: false, output: `ERROR: Could not list directory: ${String(err)}` }
    }
  },
)

register(
  {
    name: 'filesystem:find_files',
    description: 'Find files whose path matches a glob pattern (e.g. **/*.ts)',
    inputSchema: {
      pattern: { type: 'string', description: 'Glob pattern', required: true },
      path: {
        type: 'string',
        description: 'Path to search relative to the repository root (defaults to the root)',
        required: false,
      },
    },
  },
  async (args, ctx): Promise<ToolResult> => {
    const pattern = args.pattern as string
    const searchPath = (args.path as string | undefined) ?? '.'
    const absRoot = withinWorkDir(searchPath, ctx.workDir)
    if (!absRoot) return { ok: false, output: `ERROR: Path is outside the repository: ${searchPath}` }
    try {
      const stat = statSync(absRoot)
      if (!stat.isDirectory()) {
        return { ok: false, output: `ERROR: Path is not a directory: ${searchPath}` }
      }
      const re = globToRegex(pattern)
      const matches = walkFiles(absRoot, absRoot).filter((f) => re.test(f))
      return { ok: true, output: matches.join('\n') || '(no matches)' }
    } catch (err) {
      return { ok: false, output: `ERROR: Search failed: ${String(err)}` }
    }
  },
)
