import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import type { Anthropic } from '@anthropic-ai/sdk'
import { TEXT_TYPES, type FileType } from './inputs.js'

/** Files are sealed with AES-256-GCM, under a key derived from the app's secret. */

const key = (secret: string) => Buffer.from(hkdfSync('sha256', secret, '', 'curious-retriever/attachment/v1', 32))

export function seal(secret: string, data: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(secret), iv)
  const body = Buffer.concat([cipher.update(data), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

export function unseal(secret: string, sealed: string): Buffer {
  const all = Buffer.from(sealed, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key(secret), all.subarray(0, 12))
  decipher.setAuthTag(all.subarray(12, 28))
  return Buffer.concat([decipher.update(all.subarray(28)), decipher.final()])
}

/** A file as the model reads it: a picture, a PDF or plain text. */
export function contentBlock(
  name: string,
  type: FileType,
  data: Buffer,
): Anthropic.Beta.Messages.BetaContentBlockParam {
  if (TEXT_TYPES.includes(type)) {
    return {
      type: 'document',
      title: name,
      source: { type: 'text', media_type: 'text/plain', data: data.toString('utf8') },
    }
  }
  if (type === 'application/pdf') {
    return {
      type: 'document',
      title: name,
      source: { type: 'base64', media_type: type, data: data.toString('base64') },
    }
  }
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: type as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp',
      data: data.toString('base64'),
    },
  }
}

const STARTS: Partial<Record<FileType, number[]>> = {
  'application/pdf': [0x25, 0x50, 0x44, 0x46],
  'image/png': [0x89, 0x50, 0x4e, 0x47],
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/gif': [0x47, 0x49, 0x46, 0x38],
  'image/webp': [0x52, 0x49, 0x46, 0x46],
}

/** Catches a file that isn't what it says, which the model would refuse for the whole session. */
export function looksRight(type: FileType, data: Buffer): boolean {
  if (TEXT_TYPES.includes(type)) return !data.includes(0)
  return STARTS[type]!.every((byte, i) => data[i] === byte)
}
