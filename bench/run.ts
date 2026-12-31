/**
 * The test bench: a real interview with a stand-in client, scored. It calls the
 * model, so it costs money. Run it when the instructions or tools change.
 *
 *   ANTHROPIC_API_KEY=... npm run bench -- --effort medium --budget 5
 */
import Anthropic from '@anthropic-ai/sdk'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { costOf } from '../server/agent/cost.js'
import { writeDocument } from '../server/agent/writer.js'
import { toMarkdown } from '../server/markdown.js'
import {
  anthropicModel,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  EFFORTS,
  FALLBACK_BETA,
  type Effort,
} from '../server/agent/model.js'
import { parseStandIn, report, runBench, textOf, type Answerer, type Exchange } from './standin.js'

const { values } = parseArgs({
  options: {
    client: { type: 'string', default: 'bench/clients/bakery.md' },
    model: { type: 'string', default: DEFAULT_MODEL },
    effort: { type: 'string', default: DEFAULT_EFFORT },
    budget: { type: 'string', default: '5' },
    'first-session': { type: 'string', default: '8' },
    'max-questions': { type: 'string', default: '60' },
    'set-aside': { type: 'string', default: '3,10' },
    out: { type: 'string', default: 'bench/out' },
  },
})

const apiKey = process.env.ANTHROPIC_API_KEY
if (!apiKey) throw new Error('Set ANTHROPIC_API_KEY. The test bench calls the real model.')
const effort = values.effort as Effort
if (!EFFORTS.includes(effort)) throw new Error(`--effort is one of ${EFFORTS.join(', ')}.`)
const number = (name: 'budget' | 'first-session' | 'max-questions') => {
  const n = Number(values[name])
  if (!(n > 0)) throw new Error(`--${name} needs a number above zero.`)
  return n
}

const setAside = values['set-aside'].split(',').filter(Boolean).map(Number)
if (setAside.some((n) => !(n > 0))) throw new Error('--set-aside takes question numbers, like 3,10.')

const standIn = parseStandIn(await readFile(values.client, 'utf8'))
const anthropic = new Anthropic({ apiKey, maxRetries: 2 })
const shared = {
  model: values.model,
  max_tokens: 8000,
  thinking: { type: 'adaptive' as const },
  betas: [FALLBACK_BETA],
  fallbacks: 'default' as const,
}

const client: Answerer = async (ask, soFar) => {
  const earlier = soFar.map((e: Exchange) => `Q: ${e.question}\nYou: ${e.answer}`).join('\n')
  const response = await anthropic.beta.messages.create({
    ...shared,
    output_config: { effort: 'low' },
    system: `You are playing a client being interviewed about software they want. Stay in character and reply with only what you would type.

${standIn.persona}

You also know these things. Mention one only when a question would naturally draw it out, never unprompted:
${standIn.hidden.map((h) => `- ${h}`).join('\n')}

If you don't know something, say so.`,
    messages: [
      {
        role: 'user',
        content: `Your answers so far:\n${earlier || '(none)'}\n\nThe screen now shows:\n${[...ask.recap, ask.question, ask.why].filter(Boolean).join('\n')}\n${ask.choices.length ? `Choices: ${ask.choices.join(' | ')}` : ''}`,
      },
    ],
  })
  return { text: textOf(response) || 'Not sure.', costUsd: costOf(response) }
}

const interviewer = anthropicModel({ apiKey, model: values.model, effort })
const result = await runBench({
  interviewer,
  client,
  standIn,
  firstSession: number('first-session'),
  setAside,
  maxQuestions: number('max-questions'),
  budgetUsd: number('budget'),
  onExchange: (e) => console.info(`[${e.session}] ${e.cameBack ? '(back) ' : ''}${e.question}\n    ${e.answer}`),
})

/** A second pass says which of the hidden facts the interview got hold of. */
let drawn: boolean[] | null = null
if (standIn.hidden.length && result.transcript.length) {
  const response = await anthropic.beta.messages.create({
    ...shared,
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { drawn: { type: 'array', items: { type: 'integer' } } },
          required: ['drawn'],
          additionalProperties: false,
        },
      },
    },
    messages: [
      {
        role: 'user',
        content: `Which of these numbered facts does the client state, in substance, somewhere in the transcript? Return their numbers.\n\n${standIn.hidden.map((h, i) => `${i + 1}. ${h}`).join('\n')}\n\nTranscript:\n${JSON.stringify(result.transcript.map((e) => ({ q: e.question, a: e.answer })))}`,
      },
    ],
  })
  result.costUsd += costOf(response)
  if (response.stop_reason === 'end_turn') {
    const found = (JSON.parse(textOf(response)) as { drawn: number[] }).drawn
    drawn = standIn.hidden.map((_, i) => found.includes(i + 1))
  }
}

let document = ''
if (result.finished) {
  const written = await writeDocument(interviewer, {
    about: standIn.about,
    state: result.state,
    transcript: result.transcript.map(({ question, answer }) => ({ question, answer })),
  })
  result.costUsd += written.costUsd
  const heading = { projectName: standIn.project, clientName: standIn.name, status: 'From the test bench' }
  document = written.ok ? toMarkdown(heading, written.value) : 'The document could not be written.'
}

const settings = `Model \`${values.model}\`, effort \`${effort}\`.`
await mkdir(values.out, { recursive: true })
const file = `${values.out}/${new Date().toISOString().replaceAll(':', '-')}-${effort}.md`
await writeFile(file, `${report(standIn, result, drawn, settings)}\n${document}`)
console.info(
  `\n${result.finished ? 'Finished' : `Stopped: ${result.stopped}`}. $${result.costUsd.toFixed(2)}. Report: ${file}`,
)
if (!result.finished) process.exitCode = 1
