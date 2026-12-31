import { z } from 'zod'
import { PROJECT_KINDS } from './app-summary.js'
import { parseRepo } from './repo-link.js'

/** What the owner can type. The screens and the API share these, so both say the same thing. */

export const LIMITS = {
  name: 120,
  about: 500,
  email: 254,
  noteTitle: 120,
  note: 50_000,
  topic: 200,
  notes: 100,
  topics: 100,
  answer: 8_000,
  /** A question the owner adds, and how many can be waiting at once. */
  question: 500,
  questions: 40,
  /** How many times a client can say a version is wrong. */
  corrections: 40,
  fileBytes: 3 * 1024 * 1024,
  files: 10,
  /** All of a project's files together, so a session's history stays sendable. */
  allFileBytes: 12 * 1024 * 1024,
  /** What the owner gives about an existing app. */
  appText: 50_000,
  appFiles: 5,
  /** One line of the summary of an existing app. */
  appLine: 400,
  /** Text is read in full, so it has a much smaller limit than a picture or a PDF. */
  textFileBytes: 200 * 1024,
}

const words = (max: number, missing: string) =>
  z.string().trim().min(1, missing).max(max, `Keep it under ${max} characters.`)

export const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(LIMITS.email, 'That address is too long.')
  .pipe(z.email('Enter an email address like name@example.com.'))

/** Can be left blank. Blank is stored as an empty string. */
const extra = (max: number) => z.string().trim().max(max, `Keep it under ${max} characters.`)

/** Everything about a project's client. Only the address is needed. */
export const projectDetails = z.object({
  clientEmail: email,
  clientName: extra(LIMITS.name),
  name: extra(LIMITS.name),
  about: extra(LIMITS.about),
})

/** A new project can be made from the address alone. */
export const projectInput = projectDetails.extend({
  kind: z.enum(PROJECT_KINDS).default('new'),
  clientName: projectDetails.shape.clientName.default(''),
  name: projectDetails.shape.name.default(''),
  about: projectDetails.shape.about.default(''),
})

export const noteInput = z.object({
  title: z.string().trim().max(LIMITS.noteTitle, `Keep it under ${LIMITS.noteTitle} characters.`),
  body: words(LIMITS.note, 'Paste or type something first.'),
  private: z.boolean(),
})

export const topicInput = z.object({ text: words(LIMITS.topic, 'Name the topic.') })

/** Something the owner wants the interview to find out. */
export const questionInput = z.object({
  text: words(LIMITS.question, 'Type your question first.'),
  topic: z.string().max(LIMITS.topic).default(''),
})

/** The owner settling an open question or a disagreement. */
export const settleInput = z.object({
  text: words(LIMITS.answer, 'Type your answer first.'),
})

/** What the owner types about an existing app. Blank clears it. A link is stored as "owner/name". */
export const appSourcesInput = z.object({
  pasted: extra(LIMITS.appText),
  repo: z
    .string()
    .trim()
    .max(300, 'That link is too long.')
    .refine((link) => !link || parseRepo(link), 'Paste a link like github.com/you/your-app.')
    .transform((link) => (link ? parseRepo(link)! : '')),
})

export const appLineInput = z.object({ text: words(LIMITS.appLine, 'Type the line first.') })

/** The name the client sees on the invitation. */
export const ownerName = words(LIMITS.name, 'Enter your name, as the client will see it.')

/** What a client can attach: things the interviewer can read as they are. */
export const TEXT_TYPES: readonly string[] = ['text/plain', 'text/csv', 'text/markdown']
export const FILE_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'text/plain',
  'text/csv',
  'text/markdown',
] as const
export type FileType = (typeof FILE_TYPES)[number]

export const fileInput = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.enum(FILE_TYPES, 'Attach a PDF, a picture or a plain text file.'),
  /** Base64. Four characters for every three bytes. */
  data: z
    .string()
    .min(1, 'That file is empty.')
    .max(Math.ceil(LIMITS.fileBytes / 3) * 4, 'That file is over 3 MB.'),
})

/** What is typed and picked for a question, before it is sent. */
export const typedInput = z.object({
  question: z.number().int().positive(),
  /** Left out when nothing was changed on this page, so a tab left behind can't blank what another one kept. */
  draft: z.string().max(LIMITS.answer).optional(),
  /** Missing from a page opened before questions could be set aside, which puts it in the draft. */
  choice: z.string().max(200).optional(),
})

export const answerInput = z
  .object({
    /** Which question this answers, so a second press can't answer the next one. */
    question: z.number().int().positive(),
    text: z.string().max(LIMITS.answer, `Keep it under ${LIMITS.answer} characters.`),
    choice: z.string().max(200),
    /** Sets the question aside instead, with what was typed and picked kept as it stands. */
    skipped: z.boolean(),
    /** The files shown with it. Missing from a page opened before questions could be set aside. */
    files: z.array(z.string()).optional(),
  })
  .refine((a) => a.skipped || a.text.trim() || a.choice, { message: 'Pick an answer or type one.', path: ['text'] })

/** An answer as it is stored and read: the option picked, then what was typed. */
export const answerText = ({ choice, text }: { choice: string; text: string }) =>
  [choice, text.trim()].filter(Boolean).join('\n\n')
