import type { Env } from '../env.js'

export interface Email {
  to: string
  subject: string
  text: string
}

export interface EmailSender {
  send(email: Email): Promise<void>
}

export const DEFAULT_EMAIL_FROM = 'Curious Retriever <noreply@notify.billfugina.com>'

/** The email certainly wasn't sent, so it is safe to try again. Any other error leaves that unknown. */
export class EmailRefused extends Error {}

/**
 * Resend when a key is set. Without one, local dev and previews write the email
 * to the server log. Production refuses, so sign-in links never land in a log.
 */
export function emailSender(e: Env, fetchImpl: typeof fetch = fetch): EmailSender {
  const key = e.RESEND_API_KEY
  return {
    async send(email) {
      if (!key) {
        if (e.VERCEL_ENV === 'production') throw new EmailRefused('RESEND_API_KEY is not set, so no email can be sent')
        console.info(`[email] not sent (no RESEND_API_KEY) to ${email.to}: ${email.subject}\n${email.text}`)
        return
      }
      const response = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: e.EMAIL_FROM ?? DEFAULT_EMAIL_FROM, ...email, to: [email.to] }),
        signal: AbortSignal.timeout(8000),
      })
      if (!response.ok) throw new EmailRefused(`Resend refused the email: HTTP ${response.status}`)
    },
  }
}
