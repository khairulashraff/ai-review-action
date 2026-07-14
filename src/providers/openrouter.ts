import { generateText, stepCountIs } from 'ai'
import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import type { OpenRouterProvider } from '@openrouter/ai-sdk-provider'
import type {
  AgentMessage,
  ProviderConfig,
  ToolDefinition,
  ToolResult,
  TranscriptEntry,
} from '../shared/types'
import { buildToolSet, toCoreMessages } from './aiSdkTools'

// Lifted from conduit-orchestra's OpenRouterAdapter. The app read the key from an
// encrypted secrets store; here it comes from the config (the action input) or the
// OPENROUTER_API_KEY env var. testConnection/fetchModels are dropped — not needed in CI.
export class OpenRouterAdapter {
  private apiKey(config: ProviderConfig): string | undefined {
    return config.apiKey ?? process.env.OPENROUTER_API_KEY
  }

  private provider(config: ProviderConfig): OpenRouterProvider | undefined {
    const key = this.apiKey(config)
    if (!key) return undefined
    return createOpenRouter({ apiKey: key })
  }

  async generate(
    config: ProviderConfig,
    model: string,
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const openrouter = this.provider(config)
    if (!openrouter) throw new Error('OpenRouter API key not set')
    const { text } = await generateText({
      model: openrouter.chat(model),
      prompt,
      abortSignal: signal,
    })
    return text
  }

  async agentRun(
    config: ProviderConfig,
    model: string,
    prompt: string,
    toolDefs: ToolDefinition[],
    executeTool: (name: string, args: Record<string, unknown>) => Promise<ToolResult>,
    maxIterations: number,
    signal?: AbortSignal,
    log?: (...parts: unknown[]) => void,
    onEntry?: (entry: TranscriptEntry) => void | Promise<void>,
    messages?: AgentMessage[],
  ): Promise<{ text: string }> {
    const openrouter = this.provider(config)
    if (!openrouter) throw new Error('OpenRouter API key not set')

    log?.(
      `[openrouter] agentRun start  model=${model}  tools=${toolDefs.length}  hasMessages=${messages !== undefined}`,
    )

    const tools = buildToolSet(toolDefs, executeTool, log, onEntry)

    const onStepFinish = async (step: { reasoningText?: string; text?: string }) => {
      const timestamp = new Date().toISOString()
      if (step.reasoningText)
        await onEntry?.({ kind: 'thinking', text: step.reasoningText, timestamp })
      if (step.text) await onEntry?.({ kind: 'text', text: step.text, timestamp })
    }

    if (messages && messages.length > 0) {
      const coreMessages = toCoreMessages(messages)
      coreMessages.push({ role: 'user' as const, content: prompt })
      const { text } = await generateText({
        model: openrouter.chat(model),
        messages: coreMessages,
        tools,
        stopWhen: stepCountIs(maxIterations),
        abortSignal: signal,
        onStepFinish,
      })
      log?.(`[openrouter] agentRun complete (messages)  length=${text.length}`)
      return { text }
    }

    const { text } = await generateText({
      model: openrouter.chat(model),
      prompt,
      tools,
      stopWhen: stepCountIs(maxIterations),
      abortSignal: signal,
      onStepFinish,
    })

    log?.(`[openrouter] agentRun complete  length=${text.length}`)
    return { text }
  }
}
