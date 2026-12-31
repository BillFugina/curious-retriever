import { mkdir, writeFile } from 'node:fs/promises'
import { reset } from './seed.js'

export const OWNER_SECRET_FILE = 'test-results/.owner-secret'

export default async function globalSetup() {
  const secret = await reset()
  await mkdir('test-results', { recursive: true })
  await writeFile(OWNER_SECRET_FILE, secret)
}
