import { TRPCError } from '@trpc/server'
import { randomUUID } from 'node:crypto'
import { and, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm'
import { reviseDocument, writeDocument, type Source } from './agent/writer.js'
import type { Model } from './agent/model.js'
import { schema, together } from './db/client.js'
import type { Fixing } from './db/schema.js'
import { documentVersion, latestDocument, settled, versionsOf, type StoredDocument } from './document-store.js'
import {
  alone,
  BUSY_MS,
  budgetOf,
  interviewRow,
  loadState,
  sentFiles,
  spend,
  transcriptFor,
} from './interview-store.js'
import { LIMITS } from './inputs.js'
import { toMarkdown } from './markdown.js'
import type { ProjectKind } from './app-summary.js'
import { keysFor, type Line, type PartKey } from './parts.js'
import { agentContext, clientProject, ownProject, type Deps } from './projects.js'
import { trialOf } from './trial-store.js'

/** The requirements document: written from the interview, checked by the client, signed off by the owner. */

const { interview, interviewSession, prd, prdPart, projectTopic } = schema

const refuse = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message })
const failed = () => new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'That didn’t work. Try again.' })

type Row = Awaited<ReturnType<typeof interviewRow>> & object
const overBudget = (deps: Deps, row: Row) => row.costMicros >= budgetOf(deps) * 1e6
const busy = (row: Row) => Boolean(row.busyUntil && row.busyUntil > new Date())

/** `at` is when it was read, so a page can tell the newer of two. */
export type ClientDocument = { ownerName: string; kind: ProjectKind; at: number } & (
  | { stage: 'none' | 'unwritten' | 'writing' | 'unavailable' | 'budget' }
  | {
      stage: 'written'
      version: number
      signedOff: boolean
      /** The correction being made right now, perhaps from before a reload. */
      updating: { key: PartKey; words: string } | null
      /** The ids of the corrections made, so a page that lost the answer can tell its own went through. */
      made: string[]
      parts: { key: PartKey; lines: Line[]; revision: number; checked: boolean; draft: string }[]
    }
)

const forClient = (document: StoredDocument) => ({
  stage: 'written' as const,
  version: document.version,
  signedOff: Boolean(document.signedOffAt),
  updating:
    document.fixing && document.fixing.until > Date.now()
      ? { key: document.fixing.key, words: document.fixing.words }
      : null,
  made: document.made,
  parts: document.list.map(({ key, lines, revision, checkedAt, draft }) => ({
    key,
    lines,
    revision,
    checked: Boolean(checkedAt),
    draft,
  })),
})

export async function clientDocument(deps: Deps, clientId: string, projectId: string): Promise<ClientDocument> {
  const { ownerName, kind } = await clientProject(deps.db, clientId, projectId)
  const who = { ownerName, kind, at: Date.now() }
  const row = await interviewRow(deps, projectId)
  // A trial ends in a one-page summary, never in the document.
  if (row?.status !== 'finished' || (await trialOf(deps.db, projectId))) return { ...who, stage: 'none' }
  const document = await documentVersion(deps.db, projectId, row.round)
  if (document) return { ...who, ...forClient(document) }
  if (busy(row)) return { ...who, stage: 'writing' }
  if (!deps.model) return { ...who, stage: 'unavailable' }
  return { ...who, stage: overBudget(deps, row) ? 'budget' : 'unwritten' }
}

/** What the writer reads. The owner's notes are left out: the client reads what it writes. */
async function sourceFor(deps: Deps, projectId: string): Promise<Source> {
  const [{ about, app }, state, transcript, files] = [
    await agentContext(deps.db, projectId),
    await loadState(deps, await projectFor(deps, projectId)),
    await transcriptFor(deps, projectId),
    await sentFiles(deps, projectId),
  ]
  return { about, app, state, transcript, files }
}

async function projectFor(deps: Deps, projectId: string) {
  const [found] = await deps.db.select().from(schema.project).where(eq(schema.project.id, projectId))
  const { id, name, kind, clientName } = found!
  return { id, name, kind, clientName, ownerName: '' }
}

async function draft(deps: Deps & { model: Model }, projectId: string, before?: StoredDocument) {
  const source = await sourceFor(deps, projectId)
  const previous = before && { parts: before.parts, records: before.records }
  const written = await writeDocument(deps.model, { ...source, previous })
  await spend(deps, projectId, written.costUsd)
  if (!written.ok) throw failed()
  return { parts: written.value, records: source.state.items.length, app: source.app }
}

/** Writes this round's version, if the interview is over and it isn't written yet. */
async function writeVersion(deps: Deps, projectId: string) {
  const { model } = deps
  if (!model) throw refuse('The document can’t be written yet.')
  await alone(deps, projectId, async (row) => {
    if (row.status !== 'finished' || overBudget(deps, row)) return
    if (await documentVersion(deps.db, projectId, row.round)) return
    const before = await latestDocument(deps.db, projectId)
    const { parts, records, app } = await draft({ ...deps, model }, projectId, before)
    const version = row.round
    const keys = keysFor(app ? 'changes' : 'new')
    // The parts, the version and the unfinished words are stored together or not at all, so a
    // version can't show the text of an attempt that failed.
    await together(deps.db, (tx) => {
      // What the client hadn't finished when the interview was opened again is still theirs to finish. The
      // database moves it, so their words can't turn up in an error the owner reads, and no copy is left
      // behind that they couldn't delete.
      const kept = tx
        .select({ drafts: prd.drafts })
        .from(prd)
        .where(thisVersion(projectId, before?.version ?? 0))
      const moved = tx.$with('moved').as(
        tx
          .update(prd)
          .set({ drafts: {}, fixing: null })
          .where(thisVersion(projectId, before?.version ?? 0))
          .returning({ version: prd.version }),
      )
      return [
        // Parts with no version were left by a write that failed before the two were stored together.
        tx.delete(prdPart).where(and(eq(prdPart.projectId, projectId), eq(prdPart.version, version))),
        tx.insert(prdPart).values(keys.map((key) => ({ projectId, version, key, lines: parts[key] ?? [] }))),
        tx
          .with(moved)
          .insert(prd)
          .values({ projectId, version, records, app, drafts: sql`coalesce((${kept}), '{}'::jsonb)` }),
      ]
    })
  })
}

export async function writeForClient(deps: Deps, clientId: string, projectId: string) {
  await clientProject(deps.db, clientId, projectId)
  if (await trialOf(deps.db, projectId)) throw refuse('A trial ends in a summary, not a document.')
  await writeVersion(deps, projectId)
  return clientDocument(deps, clientId, projectId)
}

/** The version the client may still change: this round's, not yet signed off. */
async function openVersion(deps: Deps, projectId: string, row: Row, version: number) {
  const found =
    row.status === 'finished' && version === row.round && (await documentVersion(deps.db, projectId, version))
  if (!found) throw refuse('The document has moved on.')
  if (found.signedOffAt) throw refuse('It has been signed off, so it can’t change now.')
  return found
}

const thisPart = (projectId: string, version: number, key: PartKey) =>
  and(eq(prdPart.projectId, projectId), eq(prdPart.version, version), eq(prdPart.key, key))

/** What the client says about a part, and what was kept there when they said it. */
type Said = { version: number; key: PartKey; seen: string }

const thisVersion = (projectId: string, version: number) => and(eq(prd.projectId, projectId), eq(prd.version, version))

/** A list of changes is corrected as a whole. */
function correctable(kind: ProjectKind, key: PartKey) {
  if (kind === 'changes' && key !== 'changes') throw refuse('The document has moved on.')
}

/**
 * Keeps what the client has typed about a part, so they can finish it later. Blank deletes it.
 *
 * It doesn't wait its turn, so it works while a correction is being made. One
 * statement checks and writes, on the row that signing off writes too, so it
 * can't land on a signed version or over words typed in another tab.
 */
async function keepDraft(
  deps: Deps,
  projectId: string,
  { version, key, seen }: Said,
  words: string,
  { sent, fixing }: { sent?: string; fixing?: Fixing } = {},
) {
  const one = { one: sql`1` }
  // Or just opened again: until the next version is written, what they typed can still go into it.
  const open = deps.db
    .select(one)
    .from(interview)
    .where(
      and(
        eq(interview.projectId, projectId),
        or(
          and(eq(interview.status, 'finished'), eq(interview.round, version)),
          and(eq(interview.status, 'open'), eq(interview.round, version + 1)),
        ),
      ),
    )
  const part = deps.db
    .select(one)
    .from(prdPart)
    .where(thisPart(projectId, version, key))
  const kept = await deps.db
    .update(prd)
    .set({
      drafts: words
        ? sql`${prd.drafts} || ${JSON.stringify({ [key]: words })}::jsonb`
        : sql`${prd.drafts} - ${key}::text`,
      // One still being made keeps its place. One that was cut short goes, and its copy of their words with it.
      fixing: sql`case when (${prd.fixing}->>'until')::bigint > ${Date.now()}::bigint
        then ${prd.fixing} else ${fixing ? sql`${JSON.stringify(fixing)}::jsonb` : sql`null`} end`,
    })
    .where(
      and(
        thisVersion(projectId, version),
        isNull(prd.signedOffAt),
        inArray(sql`coalesce(${prd.drafts}->>${key}::text, '')`, [seen, words]),
        // One already made has nothing left to keep.
        sent ? sql`not ${prd.made} @> ${JSON.stringify([sent])}::jsonb` : undefined,
        exists(part),
        exists(open),
      ),
    )
    .returning({ version: prd.version })
  if (kept.length) return
  const row = await interviewRow(deps, projectId)
  const document = row && (await openVersion(deps, projectId, row, version))
  if (!document?.list.some((p) => p.key === key)) throw refuse('The document has moved on.')
  if (sent && document.made.includes(sent)) return
  throw new TRPCError({
    code: 'CONFLICT',
    message: 'This correction has changed since, maybe in another tab. Have a look, then try again.',
  })
}

export async function saveCorrection(
  deps: Deps,
  clientId: string,
  projectId: string,
  { draft, sent, ...said }: Said & { draft: string; sent?: string },
) {
  const { kind } = await clientProject(deps.db, clientId, projectId)
  correctable(kind, said.key)
  await keepDraft(deps, projectId, said, draft.trim(), { sent })
  return clientDocument(deps, clientId, projectId)
}

const unmarked = (lines: Line[]) => lines.map(({ label, text }) => ({ label, text }))

/**
 * Marks parts as right, unless one has a correction waiting. The version's row
 * is held while it does, so a correction saved from another tab comes before or after.
 */
async function confirm(deps: Deps, projectId: string, version: number, keys: PartKey[]) {
  const ready = deps.db.$with('ready').as(
    deps.db
      .select({ version: prd.version })
      .from(prd)
      .where(and(thisVersion(projectId, version), ...keys.map((key) => sql`${prd.drafts}->>${key}::text is null`)))
      .for('update'),
  )
  const confirmed = await deps.db
    .with(ready)
    .update(prdPart)
    .set({
      checkedAt: new Date(),
      lines: sql`(select coalesce(jsonb_agg(line - 'changed' order by n), '[]'::jsonb)
        from jsonb_array_elements(${prdPart.lines}) with ordinality as l(line, n))`,
    })
    .where(
      and(
        eq(prdPart.projectId, projectId),
        eq(prdPart.version, version),
        inArray(prdPart.key, keys),
        exists(deps.db.select().from(ready)),
      ),
    )
    .returning({ key: prdPart.key })
  if (!confirmed.length) throw refuse('You started a correction here. Finish it or delete it first.')
}

export async function checkPart(
  deps: Deps,
  clientId: string,
  projectId: string,
  { version, key, revision }: { version: number; key: PartKey; revision: number },
) {
  await clientProject(deps.db, clientId, projectId)
  await alone(deps, projectId, async (row) => {
    const document = await openVersion(deps, projectId, row, version)
    const part = document.list.find((p) => p.key === key)
    // Rewritten since it was on their screen: show it again instead.
    if (!part || part.revision !== revision) return
    await confirm(deps, projectId, version, [key])
  })
  return clientDocument(deps, clientId, projectId)
}

const same = (l: Line) => JSON.stringify([l.label, l.text])

/** The client's own order for the changes. No model is called: the same lines, moved. */
export async function orderChanges(
  deps: Deps,
  clientId: string,
  projectId: string,
  { version, lines }: { version: number; lines: Line[] },
) {
  await clientProject(deps.db, clientId, projectId)
  await alone(deps, projectId, async (row) => {
    const document = await openVersion(deps, projectId, row, version)
    const part = document.list.find((p) => p.key === 'changes')
    if (!part) throw refuse('There’s no list to put in order.')
    const left = [...part.lines]
    const moved = lines.flatMap((wanted) => {
      const at = left.findIndex((l) => same(l) === same(wanted))
      return at < 0 ? [] : left.splice(at, 1)
    })
    // Rewritten since it was on their screen: show it again instead.
    if (left.length || moved.length !== lines.length) throw refuse('The list has changed. Have another look.')
    if (JSON.stringify(moved) === JSON.stringify(part.lines)) return
    await deps.db
      .update(prdPart)
      .set({ lines: moved, revision: part.revision + 1, checkedAt: null })
      .where(thisPart(projectId, version, 'changes'))
  })
  return clientDocument(deps, clientId, projectId)
}

/** One yes to the whole list of changes, as it was on their screen. */
export async function checkList(
  deps: Deps,
  clientId: string,
  projectId: string,
  { version, parts }: { version: number; parts: { key: PartKey; revision: number }[] },
) {
  const { kind } = await clientProject(deps.db, clientId, projectId)
  // A requirements document is checked a part at a time.
  if (kind !== 'changes') throw refuse('Check this one part at a time.')
  await alone(deps, projectId, async (row) => {
    const document = await openVersion(deps, projectId, row, version)
    const seen = new Map(parts.map((p) => [p.key, p.revision]))
    if (document.list.some((p) => seen.get(p.key) !== p.revision)) {
      throw refuse('The list has changed. Have another look.')
    }
    await confirm(
      deps,
      projectId,
      version,
      document.list.map((p) => p.key),
    )
  })
  return clientDocument(deps, clientId, projectId)
}

export async function fixPart(
  deps: Deps,
  clientId: string,
  projectId: string,
  {
    version,
    key,
    correction,
    seen,
    sent = randomUUID(),
    revision,
  }: {
    version: number
    key: PartKey
    correction: string
    /** Missing from a page opened before corrections were kept. It has no way to show one, so it gets none. */
    seen?: string
    /** The page's own id for this correction, the same when it is sent again. */
    sent?: string
    /** What the part was at on their screen. Missing from an older page too. */
    revision?: number
  },
) {
  const { kind } = await clientProject(deps.db, clientId, projectId)
  correctable(kind, key)
  const fixing = { id: sent, run: randomUUID(), key, words: correction, until: Date.now() + BUSY_MS }
  // Before anything that can fail or be cut short, so their words are never lost.
  if (seen !== undefined) await keepDraft(deps, projectId, { version, key, seen }, correction, { sent, fixing })
  try {
    const { model } = deps
    if (!model) throw refuse('The document can’t be changed yet.')
    await alone(deps, projectId, (row) => correct({ ...deps, model }, projectId, row, version, fixing, revision))
  } finally {
    await deps.db
      .update(prd)
      .set({ fixing: null })
      .where(and(thisVersion(projectId, version), sql`${prd.fixing}->>'run' = ${fixing.run}`))
  }
  return clientDocument(deps, clientId, projectId)
}

async function correct(
  deps: Deps & { model: Model },
  projectId: string,
  row: Row,
  version: number,
  fixing: Fixing,
  revision?: number,
) {
  const { id, key, words: correction } = fixing
  const document = await openVersion(deps, projectId, row, version)
  const part = document.list.find((p) => p.key === key)
  if (!part) throw refuse('The document has moved on.')
  // Sent again because the answer never arrived, though it was made.
  if (document.made.includes(id)) return
  // "Remove the second one" may mean another line by now. Their words are kept, and they say when.
  if (revision !== undefined && part.revision !== revision) {
    throw new TRPCError({ code: 'CONFLICT', message: 'This part has changed since. Have a look, then try again.' })
  }
  if (overBudget(deps, row)) throw refuse('Changes are paused. Please tell the person who invited you.')
  if (document.corrections.length >= LIMITS.corrections) {
    throw refuse('That’s as many changes as this document takes. Please tell the person who invited you.')
  }
  // Its turn now, whichever was sent first.
  await deps.db.update(prd).set({ fixing }).where(thisVersion(projectId, version))
  const revised = await reviseDocument(deps.model, {
    ...(await sourceFor(deps, projectId)),
    // The app as it was when this list was written, whatever has been confirmed since.
    ...(document.app && { app: document.app }),
    parts: document.parts,
    reading: key,
    correction,
    earlier: document.corrections,
  })
  await spend(deps, projectId, revised.costUsd)
  if (!revised.ok) throw failed()

  const changed = document.list.flatMap((part) => {
    const lines = revised.value[part.key]
    if (!lines || JSON.stringify(lines) === JSON.stringify(unmarked(part.lines))) return []
    const had = new Set(part.lines.map((l) => `${l.label}\n${l.text}`))
    const marked = lines.map((l) => (had.has(`${l.label}\n${l.text}`) ? l : { ...l, changed: true }))
    return [{ projectId, version, key: part.key, lines: marked, revision: part.revision + 1, checkedAt: null }]
  })
  if (!changed.length) throw refuse('That didn’t change what we wrote. Say what should be different.')
  // One statement, so a correction is made, noted and no longer waiting, or none of it.
  const rewritten = deps.db.$with('rewritten').as(
    deps.db
      .insert(prdPart)
      .values(changed)
      .onConflictDoUpdate({
        target: [prdPart.projectId, prdPart.version, prdPart.key],
        set: { lines: sql`excluded.lines`, revision: sql`excluded.revision`, checkedAt: null },
      })
      .returning({ key: prdPart.key }),
  )
  await deps.db
    .with(rewritten)
    .update(prd)
    .set({
      corrections: [...document.corrections, correction],
      made: [...document.made, id],
      // Only the words that were used: something typed since is still unfinished.
      drafts: sql`case when ${prd.drafts}->>${key}::text = ${correction}
        then ${prd.drafts} - ${key}::text else ${prd.drafts} end`,
    })
    .where(thisVersion(projectId, version))
}

/** What the owner sees of the document, and what they can do with it. */
export async function ownerDocument(deps: Deps, ownerId: string, projectId: string) {
  const { kind } = await ownProject(deps.db, ownerId, projectId)
  const row = await interviewRow(deps, projectId)
  const versions = await versionsOf(deps.db, projectId)
  const found = row && (await documentVersion(deps.db, projectId, row.round))
  const answered = row ? (await transcriptFor(deps, projectId)).length : 0
  return {
    kind,
    interview: !row || (row.status === 'open' && !answered) ? ('none' as const) : row.status,
    answered,
    writing: Boolean(row && busy(row)),
    ready: Boolean(deps.model),
    versions,
    current: found
      ? {
          version: found.version,
          signedOffAt: found.signedOffAt,
          checked: found.list.filter(settled).length,
          total: found.list.length,
          parts: found.list.map(({ key, lines }) => ({ key, lines })),
        }
      : null,
  }
}

export async function writeForOwner(deps: Deps, ownerId: string, projectId: string) {
  await ownProject(deps.db, ownerId, projectId)
  await writeVersion(deps, projectId)
  return ownerDocument(deps, ownerId, projectId)
}

const day = (date: Date) =>
  date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })

function statusOf(document: StoredDocument) {
  const version = `Version ${document.version}`
  if (document.signedOffAt) return `${version}, signed off ${day(document.signedOffAt)}`
  const checked = document.list.filter(settled).length
  if (checked === document.list.length) return `${version}, checked by the client, not signed off`
  if (document.list.some((p) => p.key === 'changes')) return `${version}, not confirmed by the client yet`
  return `${version}, not checked yet: the client has confirmed ${checked} of ${document.list.length} parts`
}

const file = (name: string, markdown: string) => ({
  filename: `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'requirements'
  }.md`,
  markdown,
})

export async function exportDocument(deps: Deps, ownerId: string, projectId: string, version: number) {
  const found = await ownProject(deps.db, ownerId, projectId)
  const document = await documentVersion(deps.db, projectId, version)
  if (!document) throw refuse('That version isn’t here.')
  const heading = { projectName: found.name, clientName: found.clientName, status: statusOf(document) }
  return file(
    `${found.name || 'requirements'} v${version}`,
    toMarkdown(heading, document.parts, document.app ?? undefined),
  )
}

/** The document as it would read now, while the interview is still going. Nothing is stored. */
export async function draftSoFar(deps: Deps, ownerId: string, projectId: string) {
  const found = await ownProject(deps.db, ownerId, projectId)
  const { model } = deps
  if (!model) throw refuse('The document can’t be written yet.')
  if (!(await interviewRow(deps, projectId))) throw refuse('The interview hasn’t started.')
  const { parts, app } = await alone(deps, projectId, async (row) => {
    if (row.status !== 'open') throw refuse('The interview is over, so write the document itself.')
    if (overBudget(deps, row)) throw refuse('This project has reached its spending limit.')
    return draft({ ...deps, model }, projectId, await latestDocument(deps.db, projectId))
  })
  const heading = {
    projectName: found.name,
    clientName: found.clientName,
    status: `Draft from an interview that is still going, ${day(new Date())}`,
  }
  return file(`${found.name || 'requirements'} draft`, toMarkdown(heading, parts, app))
}

export async function signOff(deps: Deps, ownerId: string, projectId: string, version: number) {
  await ownProject(deps.db, ownerId, projectId)
  await alone(deps, projectId, async (row) => {
    const document = await openVersion(deps, projectId, row, version)
    const unchecked = refuse('Your client hasn’t checked every part yet.')
    if (!document.list.every(settled)) throw unchecked
    // Asked again as it is signed, since a client can start a correction at any time.
    const signed = await deps.db
      .update(prd)
      .set({ signedOffAt: new Date() })
      .where(and(thisVersion(projectId, version), isNull(prd.signedOffAt), eq(prd.drafts, {})))
      .returning({ version: prd.version })
    if (!signed.length) throw unchecked
  })
  return ownerDocument(deps, ownerId, projectId)
}

/** Another round of questions, which ends in the next version. */
export async function reopen(deps: Deps, ownerId: string, projectId: string) {
  await ownProject(deps.db, ownerId, projectId)
  await alone(deps, projectId, async (row) => {
    if (row.status !== 'finished') throw refuse('The interview is still going.')
    if (!(await documentVersion(deps.db, projectId, row.round))) throw refuse('Write this version first.')
    const asked = await transcriptFor(deps, projectId)
    // A topic of the owner's, so the interviewer has to ask and can't skip it.
    const topics = await deps.db.select().from(projectTopic).where(eq(projectTopic.projectId, projectId))
    if (topics.length < LIMITS.topics) {
      await deps.db
        .insert(projectTopic)
        .values({ projectId, text: `What is new or has changed since version ${row.round}` })
    }
    await deps.db
      .update(interviewSession)
      .set({ endedAt: new Date() })
      .where(and(eq(interviewSession.projectId, projectId), isNull(interviewSession.endedAt)))
    await deps.db
      .update(interview)
      .set({
        status: 'open',
        closing: '',
        round: row.round + 1,
        reopenedAt: new Date(),
        // The reviewer starts over, on what this round adds.
        reviewPasses: 0,
        reviewedAnswers: asked.length,
      })
      .where(eq(interview.projectId, projectId))
  })
  return ownerDocument(deps, ownerId, projectId)
}
