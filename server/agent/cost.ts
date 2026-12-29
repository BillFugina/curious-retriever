import type { ModelResponse } from './model.js'

/** Dollars per million tokens: input, output, cache read, cache write. */
const PRICES: Record<string, [number, number, number, number]> = {
  'claude-opus-5-6': [4, 20, 0.2, 5],
  'claude-sonnet-5-6': [2, 10, 0.1, 2.5],
}
/** An unknown model is priced high, so a spending limit stops early rather than late. */
const UNKNOWN: [number, number, number, number] = [10, 50, 1, 12.5]

interface Tokens {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

const price = (model: string, t: Tokens) => {
  const [input, output, read, write] = PRICES[model] ?? UNKNOWN
  return (
    (t.input_tokens * input +
      t.output_tokens * output +
      (t.cache_read_input_tokens ?? 0) * read +
      (t.cache_creation_input_tokens ?? 0) * write) /
    1_000_000
  )
}

/** What one response cost in dollars, counting every attempt if a fallback ran. */
export function costOf(response: Pick<ModelResponse, 'model' | 'usage'>): number {
  const attempts = response.usage.iterations
  if (!attempts?.length) return price(response.model, response.usage)
  return attempts.reduce((sum, a) => sum + price('model' in a && a.model ? a.model : response.model, a), 0)
}
