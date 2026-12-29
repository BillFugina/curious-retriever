import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { SHOWN_TO_CLIENT, TextAreaField, TextField } from '@/components/form-fields'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { invitationStatus, projectLabels } from '@/lib/project-status'
import { trpc } from '@/lib/trpc'
import { noteInput, ownerName, projectDetails, topicInput } from '../../../server/inputs'
import type { AppRouter } from '../../../server/router'

type Detail = inferRouterOutputs<AppRouter>['owner']['project']

/** Reload this project and the list after any change. */
function useRefresh() {
  const queries = useQueryClient()
  return () =>
    Promise.all([
      queries.invalidateQueries(trpc.owner.project.queryFilter()),
      queries.invalidateQueries(trpc.owner.projects.queryFilter()),
    ])
}

const submitting = (submit: () => Promise<void>) => (event: React.FormEvent) => {
  event.preventDefault()
  void submit()
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="mt-6 flex flex-col gap-4.5">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-bold">{title}</h2>
        {hint && <p className="leading-6 text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

/** Two presses, so one slip doesn't lose a pasted email. */
function Remove({ what, onRemove, disabled }: { what: string; onRemove: () => void; disabled: boolean }) {
  const [asked, setAsked] = useState(false)
  if (!asked) {
    return (
      <Button variant="link" aria-label={`Remove ${what}`} onClick={() => setAsked(true)}>
        Remove
      </Button>
    )
  }
  return (
    <span className="flex gap-4">
      <Button variant="link" className="text-destructive" autoFocus disabled={disabled} onClick={onRemove}>
        Yes, remove it
      </Button>
      <Button variant="link" onClick={() => setAsked(false)}>
        Keep it
      </Button>
    </span>
  )
}

function Notes({ id, notes }: { id: string; notes: Detail['notes'] }) {
  const refresh = useRefresh()
  const add = useMutation(trpc.owner.addNote.mutationOptions({ onSuccess: refresh }))
  const share = useMutation(trpc.owner.setNotePrivate.mutationOptions({ onSuccess: refresh }))
  const remove = useMutation(trpc.owner.removeNote.mutationOptions({ onSuccess: refresh }))

  const form = useForm({
    defaultValues: { title: '', body: '', private: false },
    validators: { onSubmit: noteInput },
    onSubmit: async ({ value }) => {
      const saved = await add.mutateAsync({ id, ...value }).then(
        () => true,
        () => false,
      )
      if (saved) form.reset()
    },
  })

  return (
    <Section title="What you already know" hint="Notes, emails or documents. Your client never sees these.">
      {notes.length > 0 && (
        <ul className="flex flex-col gap-2.5">
          {notes.map((note) => (
            <li key={note.id} className="flex flex-col gap-2 rounded-control border-2 border-input px-4 py-3">
              {note.title && <h3 className="font-semibold break-words">{note.title}</h3>}
              <p className="max-h-32 overflow-y-auto leading-6 break-words whitespace-pre-wrap" tabIndex={0}>
                {note.body}
              </p>
              <p className="text-sm leading-5 font-bold text-muted-foreground">
                {note.private ? 'Private: the interviewer never gets this' : 'The interviewer can use this'}
              </p>
              <div className="flex flex-wrap justify-between gap-x-4">
                <Button
                  variant="link"
                  disabled={share.isPending}
                  onClick={() => share.mutate({ id, noteId: note.id, private: !note.private })}
                >
                  {note.private ? 'Let the interviewer use it' : 'Make private'}
                </Button>
                <Remove
                  what={note.title || 'this note'}
                  disabled={remove.isPending}
                  onRemove={() => remove.mutate({ id, noteId: note.id })}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote message={share.error?.message ?? remove.error?.message} />
      <form noValidate className="flex flex-col gap-4.5" onSubmit={submitting(() => form.handleSubmit())}>
        <form.Field name="title">{(field) => <TextField field={field} label="Title (optional)" />}</form.Field>
        <form.Field name="body">{(field) => <TextAreaField field={field} label="Note" />}</form.Field>
        <form.Field name="private">
          {(field) => (
            <label className="flex min-h-11 cursor-pointer items-center gap-3 leading-6">
              <input
                type="checkbox"
                className="size-6 shrink-0 accent-link"
                checked={field.state.value}
                onChange={(event) => field.handleChange(event.target.checked)}
              />
              Keep this private from the interviewer
            </label>
          )}
        </form.Field>
        <ErrorNote message={add.error?.message} />
        <Button type="submit" variant="link" className="self-start" disabled={add.isPending}>
          {add.isPending ? 'Adding…' : 'Add note'}
        </Button>
      </form>
    </Section>
  )
}

function Topics({ id, topics }: { id: string; topics: Detail['topics'] }) {
  const refresh = useRefresh()
  const add = useMutation(trpc.owner.addTopic.mutationOptions({ onSuccess: refresh }))
  const remove = useMutation(trpc.owner.removeTopic.mutationOptions({ onSuccess: refresh }))

  const form = useForm({
    defaultValues: { text: '' },
    validators: { onSubmit: topicInput },
    onSubmit: async ({ value }) => {
      const saved = await add.mutateAsync({ id, ...value }).then(
        () => true,
        () => false,
      )
      if (saved) form.reset()
    },
  })

  return (
    <Section title="Topics to cover" hint="The interview won’t finish without these.">
      {topics.length > 0 && (
        <ul className="flex flex-col gap-1">
          {topics.map((topic) => (
            <li key={topic.id} className="flex flex-wrap items-center justify-between gap-x-4">
              <span className="min-w-0 py-2 leading-6 break-words">{topic.text}</span>
              <Remove
                what={topic.text}
                disabled={remove.isPending}
                onRemove={() => remove.mutate({ id, topicId: topic.id })}
              />
            </li>
          ))}
        </ul>
      )}
      <ErrorNote message={remove.error?.message} />
      <form noValidate className="flex flex-col gap-4.5" onSubmit={submitting(() => form.handleSubmit())}>
        <form.Field name="text">{(field) => <TextField field={field} label="New topic" />}</form.Field>
        <ErrorNote message={add.error?.message} />
        <Button type="submit" variant="link" className="self-start" disabled={add.isPending}>
          {add.isPending ? 'Adding…' : 'Add topic'}
        </Button>
      </form>
    </Section>
  )
}

function Details({ project }: { project: Detail['project'] }) {
  const refresh = useRefresh()
  const save = useMutation(trpc.owner.updateProject.mutationOptions({ onSuccess: refresh }))

  const form = useForm({
    defaultValues: {
      clientEmail: project.clientEmail,
      clientName: project.clientName,
      name: project.name,
      about: project.about,
    },
    validators: { onSubmit: projectDetails },
    onSubmit: async ({ value }) => {
      await save.mutateAsync({ id: project.id, ...value }).catch(() => null)
    },
  })

  return (
    <details className="mt-6">
      <summary className="min-h-11 cursor-pointer py-2.5 font-bold text-link">Change the details</summary>
      <form noValidate className="flex flex-col gap-4.5 pt-2" onSubmit={submitting(() => form.handleSubmit())}>
        <form.Field name="clientEmail">
          {(field) => (
            <TextField
              field={field}
              label="Client’s email"
              type="email"
              help={
                project.invitedAt
                  ? 'A new address closes the project to the old one until you invite again.'
                  : undefined
              }
            />
          )}
        </form.Field>
        <form.Field name="clientName">
          {(field) => <TextField field={field} label="Client’s name (optional)" />}
        </form.Field>
        <form.Field name="name">
          {(field) => <TextField field={field} label="Project name (optional)" help={SHOWN_TO_CLIENT} />}
        </form.Field>
        <form.Field name="about">
          {(field) => <TextAreaField field={field} label="About the project (optional)" help={SHOWN_TO_CLIENT} />}
        </form.Field>
        <ErrorNote message={save.error?.message} />
        {save.isSuccess && <p role="status">Saved.</p>}
        <Button type="submit" variant="link" className="self-start" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save details'}
        </Button>
      </form>
    </details>
  )
}

function Invitation({ project, savedName }: { project: Detail['project']; savedName: string }) {
  const refresh = useRefresh()
  const invite = useMutation(trpc.owner.invite.mutationOptions({ onSuccess: refresh }))
  const [sentTo, setSentTo] = useState<string | null>(null)

  const form = useForm({
    // "Owner" is the placeholder the account is created with.
    defaultValues: { fromName: savedName === 'Owner' ? '' : savedName },
    onSubmit: async ({ value }) => {
      setSentTo(null)
      const sent = await invite.mutateAsync({ id: project.id, ...value }).then(
        () => true,
        () => false,
      )
      if (sent) setSentTo(project.clientEmail)
    },
  })

  return (
    <Section
      title="Invitation"
      hint={`Emails ${project.clientEmail} a link into this project. It works once, for 7 days.${
        project.invitedAt ? ' A new one replaces the last.' : ''
      }`}
    >
      <form noValidate className="flex flex-col gap-4.5" onSubmit={submitting(() => form.handleSubmit())}>
        <form.Field name="fromName" validators={{ onSubmit: ownerName }}>
          {(field) => <TextField field={field} label="Your name, as they’ll see it" autoComplete="name" />}
        </form.Field>
        <ErrorNote message={invite.error?.message} />
        {sentTo === project.clientEmail && (
          <p role="status" className="leading-6 font-bold">
            Invitation sent to {sentTo}.
          </p>
        )}
        <Button type="submit" disabled={invite.isPending}>
          {invite.isPending ? 'Sending…' : project.invitedAt ? 'Send a new invitation' : 'Send invitation'}
        </Button>
      </form>
    </Section>
  )
}

export function Project() {
  const { id = '' } = useParams()
  const detail = useQuery(trpc.owner.project.queryOptions({ id }))

  if (detail.isPending) return <Screen title="One moment…" />
  if (detail.isError) return <LoadProblem error={detail.error} retry={() => detail.refetch()} />

  const { project, notes, topics } = detail.data
  const { name, clientName, clientEmail } = project
  const who = clientName ? `${clientName} (${clientEmail})` : clientEmail
  // The title already shows the first label, so the line under it doesn't say it again.
  const forWhom = name ? `For ${who}. ` : clientName ? `${clientEmail}. ` : ''
  return (
    <Screen
      title={projectLabels(project)[0]!}
      hint={`${forWhom}${invitationStatus(project)}.`}
      action={
        <Button variant="link" asChild>
          <Link to="/">All projects</Link>
        </Button>
      }
    >
      <Notes id={project.id} notes={notes} />
      <Topics id={project.id} topics={topics} />
      <Invitation project={project} savedName={detail.data.ownerName} />
      <Details key={project.id} project={project} />
    </Screen>
  )
}
