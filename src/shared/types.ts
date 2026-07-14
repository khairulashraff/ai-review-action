// Slim type subset lifted from conduit-orchestra's shared/types.ts — only what the
// OpenRouter agent core, the tool registry, and the AI-SDK bridge actually reference.

// ─── Provider ───────────────────────────────────────────────────────────────

// In the app this carried an opaque handle into an encrypted secrets store. In
// CI the key is an env var / action input, so the config just carries it directly.
export interface ProviderConfig {
  apiKey?: string
  baseUrl?: string
}

// ─── Tool system ────────────────────────────────────────────────────────────

export interface ToolResult {
  ok: boolean
  output: string
}

export interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, { type: string; description?: string; required?: boolean }>
}

export interface ToolCall {
  id: string
  name: string
  input: Record<string, unknown>
}

// ─── Agent transcript / messages ──────────────────────────────────────────────

export type TranscriptEntry =
  | { kind: 'thinking'; text: string; timestamp: string }
  | { kind: 'text'; text: string; timestamp: string }
  | { kind: 'tool_call'; toolName: string; args: Record<string, unknown>; timestamp: string }
  | { kind: 'tool_result'; toolName: string; result: string; ok: boolean; timestamp: string }
  | { kind: 'user'; text: string; timestamp: string }

export interface AgentMessage {
  role: 'user' | 'assistant' | 'tool'
  content: string
  toolCalls?: ToolCall[]
  toolCallId?: string
  toolName?: string
  isError?: boolean
}
