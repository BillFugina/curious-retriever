import Anthropic from '@anthropic-ai/sdk'

/** The one place that talks to Anthropic. Tests and nothing else swap in their own `Model`. */

export type ModelMessage = Anthropic.Beta.Messages.BetaMessageParam
export type ModelTool = Anthropic.Beta.Messages.BetaTool
export type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam
export type ModelResponse = Pick<Anthropic.Beta.Messages.BetaMessage, 'content' | 'stop_reason' | 'usage' | 'model'>

export interface ModelRequest {
  system: string
  tools: ModelTool[]
  messages: ModelMessage[]
  /** A conversation that won't be continued, so there is no point caching it. */
  once?: boolean
  /** Ends the call, retries and all, when the time for it has run out. */
  signal?: AbortSignal
  /** For a call that writes a lot: how long one try may take, with no second try. */
  timeoutMs?: number
}

export interface Model {
  id: string
  respond: (request: ModelRequest) => Promise<ModelResponse>
}

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

export const DEFAULT_MODEL = 'claude-opus-5-6'
export const DEFAULT_EFFORT: Effort = 'medium'

/** If the model declines a request, the API retries it on its own fallback. */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

export function anthropicModel({ apiKey, model, effort }: { apiKey: string; model: string; effort: Effort }): Model {
  const client = new Anthropic({ apiKey, timeout: 90_000, maxRetries: 1 })
  return {
    id: model,
    respond: ({ system, tools, messages, once, signal, timeoutMs }) =>
      client.beta.messages.create(
        {
          model,
          max_tokens: 16_000,
          system,
          tools,
          messages,
          thinking: { type: 'adaptive' },
          output_config: { effort },
          // History is only ever added to, so each turn reads the last one from the cache.
          ...(once ? {} : { cache_control: { type: 'ephemeral' as const } }),
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
        },
        { signal, ...(timeoutMs ? { timeout: timeoutMs, maxRetries: 0 } : {}) },
      ),
  }
}
