import type { z } from 'zod'
import { fileInput, LIMITS } from '../../server/inputs'

/** Browsers often give a text file no type, or the wrong one. */
const BY_EXTENSION: Record<string, string> = { md: 'text/markdown', csv: 'text/csv', txt: 'text/plain' }

export const ACCEPTED_FILES = '.pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.md'

/** A picked file, ready to send, or what's wrong with it in words. */
export async function readPicked(picked: File): Promise<{ file: z.infer<typeof fileInput> } | { problem: string }> {
  if (picked.size > LIMITS.fileBytes) return { problem: 'That file is over 3 MB.' }
  const type = BY_EXTENSION[picked.name.split('.').pop()?.toLowerCase() ?? ''] ?? picked.type
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(picked)
  }).catch(() => null)
  if (data === null) return { problem: 'We couldn’t read that file.' }
  const file = fileInput.safeParse({ name: picked.name, type, data })
  return file.success ? { file: file.data } : { problem: file.error.issues[0]!.message }
}
