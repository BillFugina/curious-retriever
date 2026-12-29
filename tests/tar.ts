import { gzipSync } from 'node:zlib'

/** A tar archive the way GitHub sends one: one top folder, and a pax record for a long name. */
export function tar(files: Record<string, string>): Buffer {
  const entry = (name: string, type: string, body: Buffer) => {
    const header = Buffer.alloc(512)
    header.write(name.slice(0, 100), 0)
    header.write(body.length.toString(8).padStart(11, '0'), 124)
    header.write(type, 156)
    header.write('ustar', 257)
    return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)])
  }
  const entries = Object.entries(files).flatMap(([path, content]) => {
    const name = `repo-HEAD/${path}`
    const record = ` path=${name}\n`
    let length = record.length + 2
    while (String(length).length + record.length !== length) length = String(length).length + record.length
    const extended = name.length > 100 ? [entry('pax', 'x', Buffer.from(`${length}${record}`))] : []
    return [...extended, entry(name, '0', Buffer.from(content))]
  })
  return Buffer.concat([...entries, Buffer.alloc(1024)])
}

export const download = (files: Record<string, string>) => new Response(gzipSync(tar(files)))
