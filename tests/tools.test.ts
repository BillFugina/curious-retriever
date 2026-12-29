import { describe, expect, it } from 'vitest'
import { TOOLS } from '../server/agent/prompt.js'
import { REVIEW_TOOLS } from '../server/agent/reviewer.js'
import { REVISE_TOOLS, WRITE_TOOLS } from '../server/agent/writer.js'

interface Node {
  type?: string
  properties?: Record<string, Node>
  required?: string[]
  items?: Node
  additionalProperties?: boolean
}

/** A scripted model takes any schema. The real one turns a bad one down, on every request. */
function check(node: Node, where: string) {
  if (node.type === 'object') {
    expect(node.required, where).toEqual(Object.keys(node.properties ?? {}))
    expect(node.additionalProperties, where).toBe(false)
  }
  for (const [name, child] of Object.entries(node.properties ?? {})) check(child, `${where}.${name}`)
  if (node.items) check(node.items, `${where}[]`)
}

describe('the tool schemas', () => {
  it.each([...TOOLS, ...REVIEW_TOOLS, ...WRITE_TOOLS, ...REVISE_TOOLS].map((t) => [t.name, t]))(
    '%s requires each of its fields once',
    (name, tool) => check(tool.input_schema as Node, name),
  )
})
