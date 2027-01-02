import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { LoadProblem } from '@/components/load-problem'
import { Remove } from '@/components/remove'
import { ErrorNote } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ACCEPTED_FILES, readPicked } from '@/lib/read-file'
import { useStepAtTop } from '@/lib/start-at-top'
import { trpc } from '@/lib/trpc'
import { recall, remember } from '@/lib/unsent'
import {
  APP_SECTIONS,
  CODE,
  PASTED,
  type AppLine,
  type AppSection,
  type AppSummary,
  type Mismatch,
} from '../../../server/app-summary'
import { LIMITS } from '../../../server/inputs'
import { parseRepo } from '../../../server/repo-link'
import type { AppRouter } from '../../../server/router'

type App = inferRouterOutputs<AppRouter>['owner']['app']

/** Reload this app after any change, whether or not it worked: the server may have moved on. */
function useReload(id: string) {
  const queries = useQueryClient()
  // The project screen shows the invitation once there is a summary to send, so it is reloaded too.
  return () =>
    Promise.all([
      queries.invalidateQueries(trpc.owner.app.queryFilter({ id })),
      queries.invalidateQueries(trpc.owner.project.queryFilter({ id })),
    ])
}

function Heading({ title, hint }: { title: string; hint: ReactNode }) {
  return (
    <div className="mt-4 flex flex-col gap-1">
      <h2 className="text-xl font-bold">{title}</h2>
      <p className="leading-6 text-muted-foreground">{hint}</p>
    </div>
  )
}

function size(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** What the owner gives: pasted text, a repository, files, or any mix. */
function Sources({ id, app, onRead, back }: { id: string; app: App; onRead: () => void; back?: () => void }) {
  const reload = useReload(id)
  const unsent = `app ${id}`
  const saved = { pasted: app.pasted, repo: app.repo ? `github.com/${app.repo}` : '' }
  const [typed, setTyped] = useState(() => recall<typeof saved>(unsent) ?? saved)
  const { pasted, repo } = typed
  const type = (words: Partial<typeof saved>) => {
    const next = { ...typed, ...words }
    setTyped(next)
    remember(unsent, next.pasted === saved.pasted && next.repo === saved.repo ? undefined : next)
  }
  const [problem, setProblem] = useState<string | null>(null)
  const save = useMutation(trpc.owner.saveAppSources.mutationOptions({ onSettled: reload }))
  const add = useMutation(trpc.owner.addAppFile.mutationOptions({ onSettled: reload }))
  const remove = useMutation(trpc.owner.removeAppFile.mutationOptions({ onSettled: reload }))

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0]
    event.target.value = ''
    if (!picked) return
    setProblem(null)
    const read = await readPicked(picked)
    if ('problem' in read) return setProblem(read.problem)
    add.mutate({ id, file: read.file })
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setProblem(null)
    if (repo.trim() && !parseRepo(repo)) return setProblem('Paste a link like github.com/you/your-app.')
    const stored = await save.mutateAsync({ id, pasted, repo }).then(
      () => true,
      () => false,
    )
    if (!stored) return
    remember(unsent, undefined)
    onRead()
  }

  const nothing = !pasted.trim() && !repo.trim() && !app.files.length

  return (
    <form className="flex flex-col gap-4.5" onSubmit={(event) => void submit(event)}>
      <Heading title="What is there today?" hint="Give any of these, or all three. Your client never sees them." />
      <label className="flex flex-col gap-2">
        <span className="text-base font-bold">Paste text</span>
        <span className="text-sm leading-5 text-muted-foreground">A requirements document, notes or an email.</span>
        <Textarea
          value={pasted}
          maxLength={LIMITS.appText}
          onChange={(event) => type({ pasted: event.target.value })}
        />
      </label>
      <label className="flex flex-col gap-2">
        <span className="text-base font-bold">GitHub repository</span>
        <Input
          value={repo}
          maxLength={300}
          inputMode="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="github.com/you/your-app"
          onChange={(event) => type({ repo: event.target.value })}
        />
        <span className="text-sm leading-5 text-muted-foreground">Public repositories only for now.</span>
      </label>
      <div className="flex flex-col gap-2">
        <span className="text-base font-bold">Files</span>
        {app.files.map((file) => (
          <div
            key={file.id}
            className="flex flex-wrap items-center justify-between gap-x-4 rounded-control border-[1.5px] border-line bg-paper px-4 py-1"
          >
            <span className="min-w-0 break-words">
              {file.name} · {size(file.size)}
            </span>
            <Button
              type="button"
              variant="link"
              aria-label={`Remove ${file.name}`}
              disabled={remove.isPending}
              onClick={() => remove.mutate({ id, fileId: file.id })}
            >
              Remove
            </Button>
          </div>
        ))}
        <label className="flex min-h-12 cursor-pointer items-center justify-center rounded-control border-2 border-dashed border-input font-bold text-link has-focus-visible:outline-3 has-focus-visible:outline-offset-3 has-focus-visible:outline-ring">
          {add.isPending ? 'Adding…' : 'Add a file'}
          <input
            type="file"
            className="sr-only"
            accept={ACCEPTED_FILES}
            disabled={add.isPending}
            onChange={(event) => void pick(event)}
          />
        </label>
        <p className="text-sm leading-5 text-muted-foreground">PDF, pictures or plain text, 3 MB each.</p>
      </div>
      <ErrorNote message={problem ?? add.error?.message ?? remove.error?.message ?? save.error?.message} />
      {app.summary && (
        <p className="text-sm leading-5 font-bold">Reading again replaces the summary, your changes included.</p>
      )}
      <Button type="submit" disabled={nothing || !app.canRead || save.isPending || add.isPending}>
        Read these
      </Button>
      <p className="text-center text-sm leading-5 text-muted-foreground">
        {app.canRead ? 'Reading uses your Anthropic key.' : 'Reading needs your Anthropic key, and none is set.'}
      </p>
      {back && (
        <Button type="button" variant="link" onClick={back}>
          Back to the summary
        </Button>
      )}
    </form>
  )
}

function given(app: App) {
  return [
    ...(app.pasted ? [PASTED] : []),
    ...app.files.map((f) => f.name),
    ...(app.repo ? [`github.com/${app.repo}`] : []),
  ]
}

function Reading({ app }: { app: App }) {
  const names = given(app)
  return (
    <div className="flex flex-col gap-4.5" role="status">
      <Heading title="Reading what you gave" hint="This can take a few minutes. You can leave and come back." />
      <ul className="flex flex-col">
        {names.map((name) => (
          <li key={name} className="border-b border-line py-2.5 leading-6 break-words">
            {name}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The repository couldn't be opened: fix the link, or read the rest. */
function RepoFailed({ message, onChange, onSkip }: { message: string; onChange: () => void; onSkip?: () => void }) {
  return (
    <div className="flex flex-col gap-4.5">
      <Heading title="Reading what you gave" hint="One of these didn’t open." />
      <ErrorNote message={message} />
      <Button onClick={onChange}>Change the link</Button>
      {onSkip && (
        <Button variant="link" onClick={onSkip}>
          Go on without it
        </Button>
      )}
    </div>
  )
}

/** A line being typed: its id, or the section a new one is going into. */
type Typing = { at: string; text: string }
const unsentLine = (id: string) => `app line ${id}`

/** The text of a line, being typed. */
function LineForm({
  id,
  at,
  label,
  start,
  busy,
  onSave,
  onCancel,
  note,
  extra,
}: {
  id: string
  at: string
  label: string
  start: string
  busy: boolean
  onSave: (text: string) => void
  onCancel: () => void
  note?: string
  extra?: ReactNode
}) {
  /** From before a reload, or from before they went elsewhere. */
  const [kept] = useState(() => recall<Typing>(unsentLine(id)))
  const [text, setText] = useState(kept?.at === at ? kept.text : start)
  const noteId = useId()
  return (
    <form
      className="flex flex-col gap-2 py-2"
      onSubmit={(event) => {
        event.preventDefault()
        onSave(text)
      }}
    >
      <Textarea
        aria-label={label}
        aria-describedby={note ? noteId : undefined}
        className="min-h-20"
        // Opened by a press. A page that comes back with it stays where it is.
        autoFocus={kept?.at !== at}
        maxLength={LIMITS.appLine}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          remember(unsentLine(id), { at, text: event.target.value } satisfies Typing)
        }}
      />
      {note && (
        <p id={noteId} className="text-[13px] leading-5 break-words text-muted-foreground">
          {note}
        </p>
      )}
      <div className="flex flex-wrap justify-between gap-x-4">
        <Button type="submit" variant="link" disabled={busy || !text.trim()}>
          Save
        </Button>
        {extra}
        <Button type="button" variant="link" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

const SAID: Record<string, string> = { [PASTED]: 'your pasted text', [CODE]: 'the code' }

function from(line: AppLine) {
  const names = line.from.map((name) => SAID[name] ?? name)
  return names.length ? `From ${names.join(' and ')}` : ''
}

/** What a link to a part of the summary points at. The links and the headings both use it. */
const spot = (part: AppSection | 'mismatches') => `app-${part}`

/** A heading its link puts the keyboard on, so that reading carries on from there. */
function PartHeading({ part, children }: { part: AppSection | 'mismatches'; children: ReactNode }) {
  return (
    <h3 id={spot(part)} tabIndex={-1} className="scroll-mt-4 text-lg font-bold">
      {children}
    </h3>
  )
}

/** Each part of the summary and how much is in it. Plain links, so Back returns to them. */
function Parts({ summary, open }: { summary: AppSummary; open: number }) {
  const parts: { part: string; title: string; count: string }[] = APP_SECTIONS.map(({ key, title }) => {
    const count = summary.lines.filter((line) => line.section === key).length
    return { part: spot(key), title, count: count ? `${count} ${count === 1 ? 'line' : 'lines'}` : 'No lines yet' }
  })
  if (open) parts.push({ part: spot('mismatches'), title: 'These don’t match', count: `${open} to answer` })
  return (
    <nav aria-label="Parts of this summary">
      <ul className="flex flex-col border-t border-line">
        {parts.map(({ part, title, count }) => (
          <li key={part} className="border-b border-line">
            <a
              href={`#${part}`}
              className="flex min-h-11 items-center justify-between gap-3 py-2 leading-6 underline-offset-4 hover:underline"
            >
              <span className="font-bold text-link">{title}</span>
              <span className="shrink-0 text-sm text-muted-foreground">{count}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}

function Summary({ id, app, who, onChange }: { id: string; app: App; who: string; onChange: () => void }) {
  const reload = useReload(id)
  /** A line's id, or the section a new line is going into. */
  const [editing, setEditing] = useState(() => recall<Typing>(unsentLine(id))?.at ?? null)
  const turnTo = (at: string | null) => {
    remember(unsentLine(id), undefined)
    setEditing(at)
  }
  const [sources, setSources] = useState(false)
  const done = { onSuccess: () => turnTo(null), onSettled: reload }
  const add = useMutation(trpc.owner.addAppLine.mutationOptions(done))
  const edit = useMutation(trpc.owner.editAppLine.mutationOptions(done))
  const remove = useMutation(trpc.owner.removeAppLine.mutationOptions(done))
  const answer = useMutation(trpc.owner.answerAppMismatch.mutationOptions({ onSettled: reload }))
  const confirm = useMutation(trpc.owner.confirmApp.mutationOptions({ onSettled: reload }))

  const summary = app.summary!
  const open = summary.mismatches.filter((m: Mismatch) => !m.answer)
  const problem = [add, edit, remove, answer, confirm].find((m) => m.error)?.error?.message

  return (
    <div className="flex flex-col gap-4.5">
      <Heading title="What it does today" hint={`Fix anything wrong. ${who} will see these lines.`} />
      <Parts summary={summary} open={open.length} />
      {summary.lines.some((line) => line.from.length > 0) && (
        <Button variant="link" className="self-start" aria-expanded={sources} onClick={() => setSources(!sources)}>
          {sources ? 'Hide where each line came from' : 'Show where each line came from'}
        </Button>
      )}
      {APP_SECTIONS.map((section) => (
        <section key={section.key} className="flex flex-col">
          <PartHeading part={section.key}>{section.title}</PartHeading>
          <ul className="flex flex-col">
            {summary.lines
              .filter((line) => line.section === section.key)
              .map((line) => (
                <li key={line.id} className="border-b border-line">
                  {editing === line.id ? (
                    <LineForm
                      id={id}
                      at={line.id}
                      label="Change this line"
                      start={line.text}
                      busy={edit.isPending}
                      onSave={(text) => edit.mutate({ id, lineId: line.id, text })}
                      onCancel={() => turnTo(null)}
                      note={from(line)}
                      extra={
                        <Remove
                          what="this line"
                          disabled={remove.isPending}
                          onRemove={() => remove.mutate({ id, lineId: line.id })}
                        />
                      }
                    />
                  ) : (
                    <button
                      type="button"
                      className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 py-2 text-left"
                      onClick={() => turnTo(line.id)}
                    >
                      <span className="flex min-w-0 flex-col break-words">
                        <span className="leading-6">{line.text}</span>
                        {sources && line.from.length > 0 && (
                          <span className="text-[13px] leading-5 font-extrabold text-link">{from(line)}</span>
                        )}
                      </span>
                      <span className="shrink-0 text-[13px] font-extrabold text-link">Edit ›</span>
                    </button>
                  )}
                </li>
              ))}
          </ul>
          {editing === section.key ? (
            <LineForm
              id={id}
              at={section.key}
              label={`New line under ${section.title}`}
              start=""
              busy={add.isPending}
              onSave={(text) => add.mutate({ id, section: section.key, text })}
              onCancel={() => turnTo(null)}
            />
          ) : (
            <Button
              variant="link"
              className="self-start"
              aria-label={`Add a line under ${section.title}`}
              onClick={() => turnTo(section.key)}
            >
              Add a line
            </Button>
          )}
        </section>
      ))}
      {open.length > 0 && <PartHeading part="mismatches">These don’t match</PartHeading>}
      {open.map((mismatch) => (
        <div key={mismatch.id} className="flex flex-col gap-1 rounded-control bg-note px-4 pt-3 pb-1">
          <p className="leading-6 break-words">{mismatch.text}</p>
          <p className="leading-6 break-words text-muted-foreground">If it’s built, we add: “{mismatch.claim}”</p>
          <div className="flex flex-wrap gap-x-6">
            <Button
              variant="link"
              disabled={answer.isPending}
              onClick={() => answer.mutate({ id, mismatchId: mismatch.id, built: false })}
            >
              It’s not built
            </Button>
            <Button
              variant="link"
              disabled={answer.isPending}
              onClick={() => answer.mutate({ id, mismatchId: mismatch.id, built: true })}
            >
              It is built
            </Button>
          </div>
        </div>
      ))}
      <ErrorNote message={problem} />
      {app.checkedAt ? (
        <>
          <p role="status" className="leading-6 font-bold">
            You said this is right. {who.charAt(0).toUpperCase() + who.slice(1)} reads these lines first.
          </p>
          <Button variant="link" asChild>
            <Link to={{ search: '?tab=setup' }}>Go to the invitation</Link>
          </Button>
        </>
      ) : (
        <>
          {app.shared && (
            <p className="leading-6">Until you say this is right, {who} gets the version you last confirmed.</p>
          )}
          <Button disabled={confirm.isPending} onClick={() => confirm.mutate({ id, revision: app.revision })}>
            This is right
          </Button>
          <p className="text-center text-sm leading-5 text-muted-foreground">
            {summary.lines.some((line) => line.from.includes(CODE))
              ? 'Code shows what’s built, not what people use.'
              : 'What you gave may not match what people use.'}
          </p>
        </>
      )}
      <Button variant="link" onClick={onChange}>
        Change what you gave
      </Button>
    </div>
  )
}

/** What an existing app does today: given, read, then checked by the owner. */
export function ExistingApp({ id, who }: { id: string; who: string }) {
  const reload = useReload(id)
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const changing = search.get('step') === 'change'
  const go = (step: 'summary' | 'change', { replace = false } = {}) =>
    void navigate({ search: step === 'change' ? '?tab=app&step=change' : '?tab=app' }, { replace })
  const found = useQuery({
    ...trpc.owner.app.queryOptions({ id }),
    // Someone who reloads during a reading sees it arrive.
    refetchInterval: (query) => (query.state.data?.reading ? 5000 : false),
  })
  // What they gave has been read, so the form is behind them. By then they may have gone to another page.
  const onSuccess = () => {
    const { pathname, search: now } = window.location
    if (pathname === `/projects/${id}` && now.includes('step=change')) go('summary', { replace: true })
  }
  const read = useMutation(trpc.owner.readApp.mutationOptions({ onSuccess, onSettled: reload }))

  const within = useRef<HTMLDivElement>(null)
  const app = found.data
  const step = !app
    ? undefined
    : read.isPending || app.reading
      ? 'reading'
      : app.summary && !changing
        ? 'summary'
        : read.error?.data?.code === 'UNPROCESSABLE_CONTENT'
          ? 'failed'
          : 'sources'
  useStepAtTop(step, within)
  // Being read since before a reload, or for another tab: what comes next is the summary.
  const readElsewhere = changing && Boolean(app?.reading) && !read.isPending
  useEffect(() => {
    if (readElsewhere) void navigate({ search: '?tab=app' }, { replace: true })
  }, [readElsewhere, navigate])

  if (!app) {
    if (found.isError) return <LoadProblem error={found.error} retry={() => found.refetch()} />
    return <p className="leading-6">One moment…</p>
  }
  const change = () => {
    read.reset()
    go('change', { replace: changing })
  }
  const others = Boolean(app.pasted || app.files.length)
  return (
    <div ref={within} className="flex flex-col gap-4.5">
      {step === 'reading' ? (
        <Reading app={app} />
      ) : step === 'failed' ? (
        <RepoFailed
          message={read.error!.message}
          onChange={change}
          onSkip={others ? () => read.mutate({ id, skipRepo: true }) : undefined}
        />
      ) : step === 'summary' ? (
        <Summary id={id} app={app} who={who} onChange={change} />
      ) : (
        <>
          <ErrorNote message={read.error?.message} />
          <Sources
            id={id}
            app={app}
            onRead={() => read.mutate({ id })}
            back={app.summary ? () => go('summary') : undefined}
          />
        </>
      )}
    </div>
  )
}
