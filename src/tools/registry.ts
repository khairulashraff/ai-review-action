import type { ToolDefinition, ToolResult } from '../shared/types'

// Trimmed from conduit's ToolExecutionContext: in CI a tool only needs the
// working directory (the checkout) and an abort signal. No todo store, no
// per-command approval, no secrets handle.
export interface ToolExecutionContext {
  workDir: string
  signal?: AbortSignal
}

interface RegisteredTool {
  definition: ToolDefinition
  execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolResult>
}

const tools = new Map<string, RegisteredTool>()

export function register(
  definition: ToolDefinition,
  execute: (args: Record<string, unknown>, ctx: ToolExecutionContext) => Promise<ToolResult>,
): void {
  tools.set(definition.name, { definition, execute })
}

export function get(name: string): ToolDefinition | undefined {
  return tools.get(name)?.definition
}

export function listTools(): ToolDefinition[] {
  return Array.from(tools.values()).map((t) => t.definition)
}

function validateArgs(
  args: Record<string, unknown>,
  schema: ToolDefinition['inputSchema'],
): string | null {
  for (const [key, spec] of Object.entries(schema)) {
    if (spec.required === false) continue
    const val = args[key]
    if (val === undefined || val === null) {
      return `ERROR: Missing required argument: ${key}`
    } else if (spec.type === 'string' && typeof val !== 'string') {
      return `ERROR: Argument "${key}" must be a string`
    } else if (spec.type === 'number' && typeof val !== 'number') {
      return `ERROR: Argument "${key}" must be a number`
    } else if (spec.type === 'boolean' && typeof val !== 'boolean') {
      return `ERROR: Argument "${key}" must be a boolean`
    } else if (spec.type === 'object' && (typeof val !== 'object' || val === null)) {
      return `ERROR: Argument "${key}" must be an object or array`
    }
  }
  return null
}

export async function execute(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext,
): Promise<ToolResult> {
  const tool = tools.get(name)
  if (!tool) {
    return { ok: false, output: `ERROR: Unknown tool: ${name}` }
  }

  const validationError = validateArgs(args, tool.definition.inputSchema)
  if (validationError) {
    return { ok: false, output: validationError }
  }

  try {
    return await tool.execute(args, ctx)
  } catch (err) {
    return { ok: false, output: `ERROR: Tool "${name}" error: ${String(err)}` }
  }
}
