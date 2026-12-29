import { requireMcpAuth } from '@better-auth/mcp'
import { createMcpHandler } from '@modelcontextprotocol/server'
import type { Auth } from './auth.js'
import { ownerBehind, touch } from './connections.js'
import { appOrigin, mcpResource } from './env.js'
import { buildServer, type AgentSession } from './mcp-tools.js'
import type { Deps } from './projects.js'

/**
 * The owner's agent connects here (/api/mcp). It signs in through the app's own
 * OAuth server, and every call checks the approval again.
 */

const handler = createMcpHandler(
  (ctx) => {
    const session = ctx.authInfo?.extra?.session as AgentSession | undefined
    if (!session) throw new Error('An MCP request reached the server without a verified owner.')
    return buildServer(session)
  },
  { onerror: (error) => console.error('[mcp]', error) },
)

/** A 401 that sends the agent back through sign-in (RFC 6750 and RFC 9728). */
function signInAgain(origin: string, description: string): Response {
  const metadata = `${origin}/.well-known/oauth-protected-resource/api/mcp`
  return Response.json(
    { jsonrpc: '2.0', error: { code: -32000, message: description }, id: null },
    {
      status: 401,
      headers: {
        'WWW-Authenticate': `Bearer resource_metadata="${metadata}", error="invalid_token", error_description="${description}"`,
      },
    },
  )
}

export function mcpRequest(auth: Auth, deps: Deps, request: Request): Promise<Response> {
  const origin = appOrigin(deps.env)
  const protect = requireMcpAuth(
    auth,
    async (verified, claims) => {
      const userId = typeof claims.sub === 'string' ? claims.sub : ''
      const clientId = typeof claims.azp === 'string' ? claims.azp : ''
      const owner = userId && clientId ? await ownerBehind(deps.db, userId, clientId, claims.iat ?? 0) : null
      // Disconnecting in the app removes the approval, so tokens stop working at once.
      if (!owner) return signInAgain(origin, 'This app is not connected. Connect it again to continue.')
      await touch(deps.db, userId, clientId)
      const session: AgentSession = { deps, owner, clientId }
      const token = verified.headers.get('authorization')?.replace(/^(Bearer|DPoP)\s+/i, '') ?? ''
      const scopes = typeof claims.scope === 'string' ? claims.scope.split(' ') : []
      return handler.fetch(verified, { authInfo: { token, clientId, scopes, extra: { session } } })
    },
    // Asked for in the first refusal, so an app gets a token it can renew.
    { resource: mcpResource(deps.env), challengeScopes: ['openid', 'offline_access'] },
  )
  return protect(request)
}
