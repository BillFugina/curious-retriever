/**
 * Checks the reviewer on a transcript with gaps planted in it: each one should
 * come back as a follow-up. It calls the model, so it costs money.
 *
 *   ANTHROPIC_API_KEY=... npm run bench:review
 */
import Anthropic from '@anthropic-ai/sdk'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { costOf } from '../server/agent/cost.js'
import {
  anthropicModel,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  EFFORTS,
  FALLBACK_BETA,
  type Effort,
} from '../server/agent/model.js'
import { review } from '../server/agent/reviewer.js'
import { startingTopics } from '../server/agent/state.js'
import { textOf } from './standin.js'

const { values } = parseArgs({
  options: {
    transcript: { type: 'string', default: 'bench/transcripts/bakery-gaps.json' },
    model: { type: 'string', default: DEFAULT_MODEL },
    effort: { type: 'string', default: DEFAULT_EFFORT },
    out: { type: 'string', default: 'bench/out' },
  },
})

const apiKey = process.env.ANTHROPIC_API_KEY
if (!apiKey) throw new Error('Set ANTHROPIC_API_KEY. This check calls the real model.')
const effort = values.effort as Effort
if (!EFFORTS.includes(effort)) throw new Error(`--effort is one of ${EFFORTS.join(', ')}.`)

const { about, planted, transcript } = JSON.parse(await readFile(values.transcript, 'utf8')) as {
  about: string
  planted: string[]
  transcript: { question: string; answer: string }[]
}
const topics = startingTopics(['Pickup times']).map((t) => ({ ...t, status: 'covered' as const }))

const found = await review(anthropicModel({ apiKey, model: values.model, effort }), {
  stage: 'ending',
  about,
  notes: [],
  state: { clientName: 'Rosa', projectName: 'Bakery pre-orders', topics, items: [] },
  transcript,
})
if (!found.ok) throw new Error('The reviewer could not be read.')

/** A second pass says which planted gaps the follow-ups go after. */
const judged = await new Anthropic({ apiKey, maxRetries: 2 }).beta.messages.create({
  model: values.model,
  max_tokens: 8000,
  thinking: { type: 'adaptive' },
  betas: [FALLBACK_BETA],
  fallbacks: 'default',
  output_config: {
    effort: 'low',
    format: {
      type: 'json_schema',
      schema: {
        type: 'object',
        properties: { covered: { type: 'array', items: { type: 'integer' } } },
        required: ['covered'],
        additionalProperties: false,
      },
    },
  },
  messages: [
    {
      role: 'user',
      content: `Which of these numbered gaps would be filled by the answers to one or more of the follow-up questions? Return their numbers.\n\n${planted.map((g, i) => `${i + 1}. ${g}`).join('\n')}\n\nFollow-up questions:\n${JSON.stringify(found.followUps.map((f) => f.question))}`,
    },
  ],
})
if (judged.stop_reason !== 'end_turn') throw new Error(`The judge stopped early: ${judged.stop_reason}`)
const { covered } = JSON.parse(textOf(judged)) as { covered: number[] }
const hits = planted.map((_, i) => covered.includes(i + 1))
const costUsd = found.costUsd + costOf(judged)

const report = `# Reviewer check

Model \`${values.model}\`, effort \`${effort}\`. ${hits.filter(Boolean).length} of ${planted.length} planted gaps came back. Cost $${costUsd.toFixed(2)}.

## Planted gaps

${planted.map((gap, i) => `- ${hits[i] ? '✅' : '❌'} ${gap}`).join('\n')}

## Follow-ups

${found.followUps.map((f) => `- ${f.question} (Missing: ${f.missing})`).join('\n') || '- none'}
`
await mkdir(values.out, { recursive: true })
await writeFile(`${values.out}/${new Date().toISOString().replaceAll(':', '-')}-reviewer.md`, report)
console.info(report)
if (hits.includes(false)) process.exitCode = 1
