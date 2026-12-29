import { handleMcp } from '../server/handlers.js'

// The owner's agent. The server is stateless, so GET and DELETE are refused by the MCP handler.
export const GET = handleMcp
export const POST = handleMcp
export const DELETE = handleMcp
