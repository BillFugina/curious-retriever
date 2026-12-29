import { handleAuth } from '../server/handlers.js'

// OAuth discovery. vercel.json rewrites /.well-known/* here; request.url keeps the original path.
export const GET = handleAuth
