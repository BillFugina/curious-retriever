import { handleCron } from '../server/handlers.js'

// vercel.json calls this once a day, on production only.
export const GET = handleCron
