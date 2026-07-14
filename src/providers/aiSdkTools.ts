import { tool, jsonSchema } from 'ai'
import type { ToolSet, Schema, ModelMessage, TextPart, ToolCallPart, ToolResultPart } from 'ai'
import type { AgentMessage, ToolDefinition, ToolResult, TranscriptEntry } from '../shared/types'

const COLON_RE = /:/g

function toSafe(name: string): string {
  return name.replace(COLON_RE, '__')
}

export function buildToolSet(
  toolDefs: ToolDefinition[],
  executeTool: (name: string, args: Record<string, unknown>) => Promise<ToolResult>,
  log?: (...parts: unknown[]) => void,
  onEntry?: (entry: TranscriptEntry) => void | Promise<void>,
): ToolSet {
  const entries = toolDefs.map((t) => {
    const properties = Object.fromEntries(
      Object.entries(t.inputSchema).map(([k, v]) => [
        k,
        { type: v.type, description: v.description ?? '' },
      ]),
    )
    const required = Object.entries(t.inputSchema)
      .filter(([, v]) => v.required !== false)
      .map(([k]) => k)

    return [
      toSafe(t.name),
      tool<Record<string, unknown>, { output: string } | { error: string }>({
        description: t.description,
        inputSchema: jsonSchema({ type: 'object', properties, required }) as Schema<
          Record<string, unknown>
        >,
        execute: async (args) => {
          const callTimestamp = new Date().toISOString()
          await onEntry?.({ kind: 'tool_call', toolName: t.name, args, timestamp: callTimestamp })
          log?.(`[ai-sdk] tool → ${t.name}`, args)
          const result = await executeTool(t.name, args)
          log?.(`[ai-sdk] tool ← ${t.name}  ok=${result.ok}`)
          const resultTimestamp = new Date().toISOString()
          await onEntry?.({
            kind: 'tool_result',
            toolName: t.name,
            result: result.output,
            ok: result.ok,
            timestamp: resultTimestamp,
          })
          return result.ok ? { output: result.output } : { error: result.output }
        },
      }),
    ] as const
  })
  return Object.fromEntries(entries)
}

// Converts the provider-agnostic AgentMessage[] into the AI SDK's ModelMessage[].
// Assistant text is merged with tool calls into a single turn so a function-call
// turn is never preceded by a standalone model text turn.
export function toCoreMessages(messages: AgentMessage[]): ModelMessage[] {
  return messages.map((m) => {
    if (m.role === 'user') {
      return { role: 'user' as const, content: m.content }
    }
    if (m.role === 'tool') {
      return {
        role: 'tool' as const,
        content: [
          {
            type: 'tool-result' as const,
            toolCallId: m.toolCallId!,
            toolName: m.toolName ?? 'unknown',
            output: { type: 'text' as const, value: m.content },
          } satisfies ToolResultPart,
        ],
      }
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      const content: (TextPart | ToolCallPart)[] = []
      if (m.content) content.push({ type: 'text', text: m.content })
      for (const tc of m.toolCalls) {
        content.push({ type: 'tool-call', toolCallId: tc.id, toolName: tc.name, input: tc.input })
      }
      return { role: 'assistant' as const, content }
    }
    return {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: m.content } satisfies TextPart],
    }
  })
}
