/**
 * Stands in for the model. It answers each agent's one tool with invented
 * content, so the tests need no key and cost nothing. Run directly, it serves
 * the part of Anthropic's API the app calls.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import type { Model, ModelRequest, ModelResponse } from '../server/agent/model.js'
import { PASTED } from '../server/app-summary.js'
import { MODEL_PORT } from './settings.js'

/** An invented client who wants a tool library app. */
export const QUESTIONS = [
  'How do people borrow a tool today?',
  'What goes wrong most often?',
  'Who keeps the list of tools?',
  'What should happen when a tool comes back late?',
]
const CHOICES = ['They ask at the desk', 'They send a message']

const PRIORITY = ['Must have', 'Should have', 'Could have']
const AREAS = ['lending', 'returns', 'members', 'reminders', 'repairs', 'reports']

const lines = (count: number, make: (i: number) => { label: string; text: string }) =>
  Array.from({ length: count }, (_, i) => make(i))

/** Long on purpose: the requirements part runs well past one screen. */
function writtenDocument() {
  const plain = (text: string, count = 3) =>
    lines(count, (i) => ({ label: '', text: `${text} This is point ${i + 1}, about ${AREAS[i % AREAS.length]}.` }))
  return {
    problem: plain('About one tool in five comes back late, and nobody can say who has it.'),
    goals: plain('Know where every tool is. Selling tools is left out.'),
    users: plain('Members borrow tools and two volunteers run the desk.'),
    today: plain('A paper binder at the desk records each loan.'),
    requirements: lines(20, (i) => ({
      label: PRIORITY[Math.min(2, Math.floor(i / 7))]!,
      text: `Requirement ${i + 1}: a volunteer can handle ${AREAS[i % AREAS.length]} from a phone at the desk.`,
    })),
    data: plain('Each tool has a name, a shelf and who has it now.'),
    privacy: plain('Only volunteers see a member’s phone number.'),
    connections: plain('A text message goes out the day before a tool is due.'),
    rollout: plain('Start with hand tools, then add power tools once a month goes well.'),
    open: plain('What should a late fee be, if any?', 2),
  }
}

const changeList = () => ({
  changes: [
    { label: 'Fix', text: 'The due date should show on the loan, because today it is left blank.' },
    { label: 'New', text: 'Send a text the day before a tool is due.' },
    { label: 'Change', text: 'Search should find a tool by part of its name.' },
    { label: 'New', text: 'Let a member reserve a tool for Saturday.' },
  ],
  keep: [{ label: '', text: 'Adding a new tool takes a few taps.' }],
  privacy: [{ label: '', text: 'A member should see only their own loans.' }],
  open: [{ label: '', text: 'Who can change a due date?' }],
})

const appSummary = () => ({
  lines: [
    { section: 'can', text: 'Volunteers can lend a tool and mark it returned.', from: [] },
    { section: 'can', text: 'Volunteers can add a tool.', from: [] },
    { section: 'keeps', text: 'Tools, members and loans.', from: [] },
    { section: 'connects', text: 'It sends email to members.', from: [] },
  ],
  mismatches: [],
})

const APP_PARTS = [
  ['can', 20],
  ['keeps', 11],
  ['connects', 6],
] as const

/** As long as a real one, every line from a file with a long name, and one thing in doubt. */
const longAppSummary = (files: string[]) => ({
  lines: APP_PARTS.flatMap(([section, count]) =>
    lines(count, (i) => ({ label: section, text: `Line ${i + 1}: how the desk handles ${AREAS[i % AREAS.length]}.` })),
  ).map(({ label, text }) => ({ section: label, text, from: files })),
  mismatches: [
    { section: 'can', text: 'The notes mention fines and the list doesn’t.', claim: 'Volunteers can charge a fine.' },
  ],
})

/** The files given about an app, which the reader is told in its first block. */
function filesGiven(request: ModelRequest) {
  const first = Array.isArray(request.messages[0]?.content) ? request.messages[0].content[0] : undefined
  if (first?.type !== 'text') return []
  return (JSON.parse(first.text) as { material: string[] }).material.filter((name) => name !== PASTED)
}

const describedFrom = (files: string[]) => (files.length ? longAppSummary(files) : appSummary())

/** The writer is asked for JSON, then told what to do with it. */
function sent(request: ModelRequest): Record<string, unknown> {
  const content = request.messages[0]?.content
  if (typeof content !== 'string') return {}
  return JSON.parse(content.slice(0, content.lastIndexOf('\n\n'))) as Record<string, unknown>
}

/** A correction adds its words as a line of the part being read. */
function rewritten(request: ModelRequest) {
  const { document, client_is_reading: key, correction } = sent(request)
  const part = (document as Record<string, { label: string; text: string }[]>)[key as string] ?? []
  const label = key === 'requirements' ? 'Should have' : ''
  return { parts: [{ key, lines: [...part, { label, text: String(correction) }] }] }
}

let calls = 0
const toolCall = (name: string, input: unknown) => ({ type: 'tool_use' as const, id: `toolu_${++calls}`, name, input })

function nextQuestion(request: ModelRequest) {
  const asked = request.messages.filter((m) => m.role === 'assistant').length
  const note =
    asked > 0
      ? [
          toolCall('record_answer', { topic_ref: 't1', summary: `The client answered question ${asked}.` }),
          toolCall('propose_requirement', { topic_ref: 't1', requirement: `Requirement ${asked}`, priority: 'must' }),
        ]
      : [toolCall('mark_topic', { topic_ref: 't1', status: 'active' })]
  const question = toolCall('ask', {
    recap: [],
    question: QUESTIONS[asked % QUESTIONS.length],
    why: 'It shapes what gets built.',
    choices: asked === 0 ? CHOICES : [],
    topic_ref: 't1',
  })
  return [...note, question]
}

export function respond(request: ModelRequest): ModelResponse {
  const has = (name: string) => request.tools.some((t) => t.name === name)
  const content = has('ask')
    ? nextQuestion(request)
    : has('queue_follow_ups')
      ? [toolCall('queue_follow_ups', { follow_ups: [] })]
      : has('write_document')
        ? [toolCall('write_document', writtenDocument())]
        : has('write_change_list')
          ? [toolCall('write_change_list', changeList())]
          : has('rewrite_parts')
            ? [toolCall('rewrite_parts', rewritten(request))]
            : has('write_app_summary')
              ? [toolCall('write_app_summary', describedFrom(filesGiven(request)))]
              : undefined
  if (!content) throw new Error(`the stand-in has no answer for ${request.tools.map((t) => t.name).join(', ')}`)
  return {
    model: 'claude-opus-5-6',
    content: content as ModelResponse['content'],
    stop_reason: 'tool_use',
    usage: { input_tokens: 1000, output_tokens: 100 } as ModelResponse['usage'],
  }
}

export const standIn: Model = { id: 'claude-opus-5-6', respond: async (request) => respond(request) }

/** Who is listening to each channel of the stand-in for Ably. */
const listeners = new Map<ServerResponse, string>()
let events = 0

/** The three parts of Ably the app uses: a token, a publish and an event stream. */
function ably(req: IncomingMessage, res: ServerResponse) {
  const { pathname, searchParams } = new URL(req.url!, 'http://stand-in')
  res.setHeader('access-control-allow-origin', '*')
  if (pathname === '/ably/listeners') return void res.end(String(listeners.size))
  if (pathname === '/ably/sse') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    res.write(':listening\n\n')
    listeners.set(res, searchParams.get('channels')!)
    return void res.on('close', () => listeners.delete(res))
  }
  const published = pathname.match(/^\/ably\/channels\/([^/]+)\/messages$/)
  if (published) {
    const channel = decodeURIComponent(published[1]!)
    for (const [listener, wanted] of listeners) {
      if (wanted === channel) listener.write(`id: ${++events}\nevent: message\ndata: {"name":"changed"}\n\n`)
    }
    return void res.writeHead(201).end('{}')
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ token: 'stand-in', expires: Date.now() + 60 * 60 * 1000 }))
}

function serve() {
  createServer(async (req, res) => {
    if (req.url?.startsWith('/ably/')) return ably(req, res)
    if (req.method === 'GET') return void res.end('ok')
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const request = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest
      const message = { id: `msg_${++calls}`, type: 'message', role: 'assistant', stop_sequence: null }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ...message, ...respond(request) }))
    } catch (error) {
      console.error('[stand-in]', error)
      // Not one the app's client tries again.
      res.statusCode = 400
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: String(error) } }))
    }
  }).listen(MODEL_PORT, '127.0.0.1')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) serve()
