/**
 * Checks the writer on a stored transcript: a whole document, then one
 * correction. It calls the model, so it costs money.
 *
 *   ANTHROPIC_API_KEY=... npm run bench:document
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { anthropicModel, DEFAULT_EFFORT, DEFAULT_MODEL, EFFORTS, type Effort } from '../server/agent/model.js'
import { startingTopics } from '../server/agent/state.js'
import { reviseDocument, writeDocument } from '../server/agent/writer.js'
import { toMarkdown } from '../server/markdown.js'
import { PART_KEYS, partTitle } from '../server/parts.js'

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

const { about, transcript } = JSON.parse(await readFile(values.transcript, 'utf8')) as {
  about: string
  transcript: { question: string; answer: string }[]
}
const topics = startingTopics(['Pickup times']).map((t) => ({ ...t, status: 'covered' as const }))
const state = { clientName: 'Rosa', projectName: 'Bakery pre-orders', topics, items: [] }
const source = { about, state, transcript }
const model = anthropicModel({ apiKey, model: values.model, effort })

const started = Date.now()
const written = await writeDocument(model, source)
if (!written.ok) throw new Error('The writer could not be read.')
const writing = Math.round((Date.now() - started) / 1000)

const correction = 'Customers also need to be able to cancel an order until it closes the day before.'
const revised = await reviseDocument(model, {
  ...source,
  parts: written.value,
  reading: 'requirements',
  correction,
  earlier: [],
})
if (!revised.ok) throw new Error('The correction could not be read.')

const empty = PART_KEYS.filter((key) => !written.value[key]?.length)
const added = (revised.value.requirements ?? []).some((l) => /cancel/i.test(l.text))
const costUsd = written.costUsd + revised.costUsd
const parts = { ...written.value, ...revised.value }
const status = `Model ${values.model}, effort ${effort}`

const report = `# Document check

Written in ${writing} seconds. Cost $${costUsd.toFixed(2)}, correction included.

- ${empty.length ? '❌' : '✅'} Every part has something in it${empty.length ? `: not ${empty.map(partTitle).join(', ')}` : ''}
- ${added ? '✅' : '❌'} The correction reached the requirements
- Parts the correction changed: ${Object.keys(revised.value).join(', ') || 'none'}

${toMarkdown({ projectName: state.projectName, clientName: state.clientName, status }, parts)}`

await mkdir(values.out, { recursive: true })
await writeFile(`${values.out}/${new Date().toISOString().replaceAll(':', '-')}-document.md`, report)
console.info(report)
if (empty.length || !added) process.exitCode = 1
