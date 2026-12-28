import { magicLinkClient, twoFactorClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'

export const authClient = createAuthClient({ plugins: [magicLinkClient(), twoFactorClient()] })

/** Better Auth returns errors instead of throwing them. This turns one into words for the screen. */
export function errorWords(error: { message?: string; status?: number } | null | undefined): string | null {
  if (!error) return null
  if (error.status === 429) return 'Too many tries. Wait a minute, then try again.'
  return error.message || 'That didn’t work. Nothing changed. Try again.'
}
