import { TRPCError } from '@trpc/server'
import { and, asc, eq } from 'drizzle-orm'
import { readApp as read, type Material } from './agent/app-reader.js'
import { APP_LINES, CODE, PASTED, type AppSection, type AppSummary } from './app-summary.js'
import { contentBlock, looksRight, seal, unseal } from './attachments.js'
import { schema, type Db } from './db/client.js'
import { LIMITS, type fileInput } from './inputs.js'
import { alone, budgetOf, interviewRow, spend } from './interview-store.js'
import { ownProject, type Deps } from './projects.js'
import { readRepo, RepoProblem } from './repo.js'
import type { z } from 'zod'

/**
 * The owner's side of changes to an app that exists: what they give about it,
 * and the summary of what it does today, which they check.
 *
 * Every change to it runs `alone`, so two presses can't write over each other.
 */

const { existingApp, appSource } = schema

const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })

/** A project of the owner's that is about changes, and no other. */
async function ownApp(db: Db, ownerId: string, id: string) {
  const found = await ownProject(db, ownerId, id)
  if (found.kind !== 'changes') throw refuse('That project is for a new app.')
  return found
}

async function stored(db: Db, id: string) {
  await db.insert(existingApp).values({ projectId: id }).onConflictDoNothing()
  const [row] = await db.select().from(existingApp).where(eq(existingApp.projectId, id))
  return row!
}

const filesOf = (db: Db, id: string) =>
  db
    .select({ id: appSource.id, name: appSource.name, size: appSource.size })
    .from(appSource)
    .where(eq(appSource.projectId, id))
    .orderBy(asc(appSource.createdAt), asc(appSource.id))

export async function ownerApp(deps: Deps, ownerId: string, id: string) {
  await ownApp(deps.db, ownerId, id)
  const app = await stored(deps.db, id)
  const row = await interviewRow(deps, id)
  return {
    pasted: app.pasted,
    repo: app.repo,
    files: await filesOf(deps.db, id),
    summary: app.summary,
    revision: app.revision,
    checkedAt: app.checkedAt,
    /** Whether the client has a version of the lines: the one last said to be right. */
    shared: app.checked !== null,
    reading: Boolean(app.readingSince && row?.busyUntil && row.busyUntil > new Date()),
    canRead: Boolean(deps.model),
  }
}

export async function saveSources(deps: Deps, ownerId: string, id: string, typed: { pasted: string; repo: string }) {
  await ownApp(deps.db, ownerId, id)
  await alone(deps, id, async () => {
    await stored(deps.db, id)
    await deps.db.update(existingApp).set(typed).where(eq(existingApp.projectId, id))
  })
}

export async function addFile(deps: Deps, ownerId: string, id: string, file: z.infer<typeof fileInput>) {
  await ownApp(deps.db, ownerId, id)
  const data = Buffer.from(file.data, 'base64')
  if (data.length > LIMITS.fileBytes) throw refuse('That file is over 3 MB.')
  if (!looksRight(file.type, data)) throw refuse('That file isn’t what its name says.')
  if (file.type.startsWith('text/') && data.length > LIMITS.textFileBytes)
    throw refuse('Keep a text file under 200 KB.')
  await alone(deps, id, async () => {
    const have = await filesOf(deps.db, id)
    if (have.length >= LIMITS.appFiles)
      throw refuse(`A project holds up to ${LIMITS.appFiles} files. Remove one first.`)
    if (have.reduce((sum, f) => sum + f.size, data.length) > LIMITS.allFileBytes) {
      throw refuse('Those files are over 12 MB together. Remove one first.')
    }
    await deps.db.insert(appSource).values({
      projectId: id,
      name: unusedName(file.name, [PASTED, CODE, ...have.map((f) => f.name)]),
      type: file.type,
      size: data.length,
      data: seal(deps.env.BETTER_AUTH_SECRET, data),
    })
  })
}

/** Lines say which source they came from by name, so no two can share one. */
function unusedName(name: string, taken: string[]) {
  if (!taken.includes(name)) return name
  let n = 2
  while (taken.includes(`${name} (${n})`)) n++
  return `${name} (${n})`
}

export async function removeFile(deps: Deps, ownerId: string, id: string, fileId: string) {
  await ownApp(deps.db, ownerId, id)
  await alone(deps, id, async () => {
    await deps.db.delete(appSource).where(and(eq(appSource.id, fileId), eq(appSource.projectId, id)))
  })
}

/** A repository that can't be opened, told apart so the screen can offer to go on without it. */
async function code(deps: Deps, repo: string) {
  try {
    return await readRepo(repo, deps.fetch)
  } catch (error) {
    if (!(error instanceof RepoProblem)) throw error
    throw new TRPCError({ code: 'UNPROCESSABLE_CONTENT', message: error.message })
  }
}

/** Reads what the owner gave and writes the summary afresh, over whatever was there. */
export async function readApp(deps: Deps, ownerId: string, id: string, { skipRepo = false } = {}) {
  const project = await ownApp(deps.db, ownerId, id)
  const { model } = deps
  if (!model) throw refuse('Reading needs your Anthropic key, and none is set.')
  await alone(deps, id, async (row) => {
    if (row.costMicros >= budgetOf(deps) * 1e6) throw refuse('This project has used all of its budget.')
    const app = await stored(deps.db, id)
    const files = await deps.db
      .select()
      .from(appSource)
      .where(eq(appSource.projectId, id))
      .orderBy(asc(appSource.createdAt), asc(appSource.id))
    const repo = skipRepo ? '' : app.repo
    if (!files.length && !app.pasted && !repo) throw refuse('Paste some text, add a link or add a file first.')

    const reading = (since: Date | null) =>
      deps.db.update(existingApp).set({ readingSince: since }).where(eq(existingApp.projectId, id))
    await reading(new Date())
    let result
    try {
      const material: Material[] = files.map((f) => ({
        name: f.name,
        content: contentBlock(f.name, f.type as never, unseal(deps.env.BETTER_AUTH_SECRET, f.data)),
      }))
      const typed = (name: string, text: string) => ({
        name,
        content: contentBlock(name, 'text/plain', Buffer.from(text)),
      })
      if (app.pasted) material.unshift(typed(PASTED, app.pasted))
      if (repo) material.push(typed(CODE, await code(deps, repo)))
      result = await read(model, { name: project.name, about: project.about, material })
    } finally {
      await reading(null)
    }
    await spend(deps, id, result.costUsd)
    if (!result.ok) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'The reading didn’t work. Try again.' })
    }
    const summary: AppSummary = {
      lines: result.value.lines.map((l) => ({ id: crypto.randomUUID(), ...l })),
      mismatches: result.value.mismatches.map((m) => ({ id: crypto.randomUUID(), ...m, answer: '' })),
    }
    await deps.db
      .update(existingApp)
      .set({ summary, revision: app.revision + 1, checkedAt: null })
      .where(eq(existingApp.projectId, id))
  })
}

/** One change to the summary. It has to be said right again afterwards. */
async function change(deps: Deps, ownerId: string, id: string, edit: (summary: AppSummary) => AppSummary) {
  await ownApp(deps.db, ownerId, id)
  await alone(deps, id, async () => {
    const app = await stored(deps.db, id)
    if (!app.summary) throw refuse('There’s no summary yet.')
    await deps.db
      .update(existingApp)
      .set({ summary: edit(app.summary), revision: app.revision + 1, checkedAt: null })
      .where(eq(existingApp.projectId, id))
  })
}

const gone = () => refuse('That line has changed. Have another look.')

export const editLine = (deps: Deps, ownerId: string, id: string, lineId: string, text: string) =>
  change(deps, ownerId, id, ({ lines, mismatches }) => {
    if (!lines.some((l) => l.id === lineId)) throw gone()
    // Reworded by the owner, so it no longer says where it came from.
    return { mismatches, lines: lines.map((l) => (l.id === lineId ? { ...l, text, from: [] } : l)) }
  })

export const addLine = (deps: Deps, ownerId: string, id: string, section: AppSection, text: string) =>
  change(deps, ownerId, id, ({ lines, mismatches }) => {
    if (lines.length >= APP_LINES) throw refuse(`A summary holds up to ${APP_LINES} lines. Remove one first.`)
    return { mismatches, lines: [...lines, { id: crypto.randomUUID(), section, text, from: [] }] }
  })

export const removeLine = (deps: Deps, ownerId: string, id: string, lineId: string) =>
  change(deps, ownerId, id, ({ lines, mismatches }) => ({ mismatches, lines: lines.filter((l) => l.id !== lineId) }))

/** "It is built" adds the line. "It's not built" leaves it out, and the answer is kept. */
export const answerMismatch = (deps: Deps, ownerId: string, id: string, mismatchId: string, built: boolean) =>
  change(deps, ownerId, id, ({ lines, mismatches }) => {
    const found = mismatches.find((m) => m.id === mismatchId)
    if (!found || found.answer) throw gone()
    if (built && lines.length >= APP_LINES) {
      throw refuse(`A summary holds up to ${APP_LINES} lines. Remove one first.`)
    }
    return {
      lines: built
        ? [...lines, { id: crypto.randomUUID(), section: found.section, text: found.claim, from: [] }]
        : lines,
      mismatches: mismatches.map((m) => (m.id === mismatchId ? { ...m, answer: built ? 'built' : 'not_built' } : m)),
    }
  })

export async function confirm(deps: Deps, ownerId: string, id: string, revision: number) {
  await ownApp(deps.db, ownerId, id)
  await alone(deps, id, async () => {
    const app = await stored(deps.db, id)
    if (!app.summary) throw refuse('There’s no summary yet.')
    if (app.revision !== revision) throw refuse('This page changed. Read it once more.')
    if (!app.summary.lines.length) throw refuse('Add at least one line first.')
    if (app.summary.mismatches.some((m) => !m.answer)) throw refuse('Say whether each of these is built first.')
    const checked = app.summary.lines.map(({ section, text }) => ({ section, text }))
    await deps.db.update(existingApp).set({ checkedAt: new Date(), checked }).where(eq(existingApp.projectId, id))
  })
}
