import { z } from 'zod'

/** What the owner can type. The screens and the API share these, so both say the same thing. */

export const LIMITS = { name: 120, email: 254, noteTitle: 120, note: 50_000, topic: 200, notes: 100, topics: 100 }

const words = (max: number, missing: string) =>
  z.string().trim().min(1, missing).max(max, `Keep it under ${max} characters.`)

export const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(LIMITS.email, 'That address is too long.')
  .pipe(z.email('Enter an email address like name@example.com.'))

export const clientInput = z.object({
  clientName: words(LIMITS.name, 'Enter the client’s name.'),
  clientEmail: email,
})

export const projectInput = clientInput.extend({ name: words(LIMITS.name, 'Give the project a name.') })

export const noteInput = z.object({
  title: z.string().trim().max(LIMITS.noteTitle, `Keep it under ${LIMITS.noteTitle} characters.`),
  body: words(LIMITS.note, 'Paste or type something first.'),
  private: z.boolean(),
})

export const topicInput = z.object({ text: words(LIMITS.topic, 'Name the topic.') })

/** The name the client sees on the invitation. */
export const ownerName = words(LIMITS.name, 'Enter your name, as the client will see it.')
