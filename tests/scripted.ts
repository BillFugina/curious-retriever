import type { Model, ModelRequest, ModelResponse } from '../server/agent/model.js'

/** A model that says what a test tells it to. No key, no cost. */

type Block = ModelResponse['content'][number]
let calls = 0

export const call = (name: string, input: unknown): Block => ({
  type: 'tool_use',
  id: `toolu_${++calls}`,
  name,
  input,
})

export const ask = (question: string, more: Record<string, unknown> = {}) =>
  call('ask', { recap: [], question, why: '', choices: [], topic_ref: 't1', ...more })

export function reply(content: Block[], stop: ModelResponse['stop_reason'] = 'tool_use'): ModelResponse {
  return {
    model: 'claude-opus-5-6',
    content,
    stop_reason: stop,
    usage: { input_tokens: 1000, output_tokens: 100 } as ModelResponse['usage'],
  }
}

export function scripted() {
  const queue: (ModelResponse | Error)[] = []
  const requests: ModelRequest[] = []
  const model: Model = {
    id: 'claude-opus-5-6',
    respond: async (request) => {
      const { signal, ...sent } = request
      delete sent.timeoutMs
      requests.push({ ...structuredClone(sent), signal })
      const next = queue.shift()
      if (!next) throw new Error('the script ran out')
      if (next instanceof Error) throw next
      return next
    },
  }
  return { model, requests, queue, say: (...responses: (ModelResponse | Error)[]) => queue.push(...responses) }
}
