import { useForm } from '@tanstack/react-form'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { z } from 'zod'
import { SHOWN_TO_CLIENT, TextAreaField, TextField } from '@/components/form-fields'
import { ErrorNote, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { trpc } from '@/lib/trpc'
import { PROJECT_KINDS, type ProjectKind } from '../../../server/app-summary'
import { projectDetails } from '../../../server/inputs'

const KINDS = [
  { kind: 'new', title: 'A new app', hint: 'Start from a blank page.' },
  { kind: 'changes', title: 'Changes to an app that exists', hint: 'Start from what it does today.' },
] as const

export function NewProject() {
  const navigate = useNavigate()
  const queries = useQueryClient()
  const create = useMutation(trpc.owner.createProject.mutationOptions())

  const form = useForm({
    defaultValues: { kind: 'new' as ProjectKind, clientEmail: '', clientName: '', name: '', about: '' },
    validators: { onSubmit: projectDetails.extend({ kind: z.enum(PROJECT_KINDS) }) },
    onSubmit: async ({ value }) => {
      const created = await create.mutateAsync(value).catch(() => null)
      if (!created) return
      await queries.invalidateQueries(trpc.owner.projects.queryFilter())
      await navigate(`/projects/${created.id}`)
    },
  })

  return (
    <Screen
      place="new project"
      title="New project"
      hint="All you need is your client’s email address. Nothing is sent yet."
      action={
        <Button variant="link" asChild>
          <Link to="/">All projects</Link>
        </Button>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4.5"
        onSubmit={(event) => {
          event.preventDefault()
          void form.handleSubmit()
        }}
      >
        <form.Field name="kind">
          {(field) => (
            <fieldset className="flex flex-col gap-2.5">
              <legend className="mb-2 text-base font-bold">What is it for?</legend>
              {KINDS.map(({ kind, title, hint }) => (
                <label
                  key={kind}
                  className={`flex cursor-pointer items-start gap-3 rounded-control border-2 px-4 py-3 has-focus-visible:outline-3 has-focus-visible:outline-offset-3 has-focus-visible:outline-ring ${
                    field.state.value === kind ? 'border-ring bg-tint' : 'border-input bg-paper'
                  }`}
                >
                  <input
                    type="radio"
                    name={field.name}
                    className="mt-0.5 size-5 shrink-0 accent-link"
                    checked={field.state.value === kind}
                    onChange={() => field.handleChange(kind)}
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-[17px] leading-6 font-bold">{title}</span>
                    <span className="text-sm leading-5 text-muted-foreground">{hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </form.Field>
        <form.Field name="clientEmail">
          {(field) => <TextField field={field} label="Client’s email" type="email" autoComplete="off" />}
        </form.Field>
        <form.Field name="clientName">
          {(field) => <TextField field={field} label="Client’s name (optional)" autoComplete="off" />}
        </form.Field>
        <form.Field name="name">
          {(field) => (
            <form.Subscribe selector={(state) => state.values.kind}>
              {(kind) => (
                <TextField
                  field={field}
                  label={kind === 'changes' ? 'App’s name (optional)' : 'Project name (optional)'}
                  help={SHOWN_TO_CLIENT}
                />
              )}
            </form.Subscribe>
          )}
        </form.Field>
        <form.Field name="about">
          {(field) => <TextAreaField field={field} label="About the project (optional)" help={SHOWN_TO_CLIENT} />}
        </form.Field>
        <ErrorNote message={create.error?.message} />
        <form.Subscribe selector={(state) => state.values.kind}>
          {(kind) => (
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? 'Creating…' : kind === 'changes' ? 'Next: what’s there today' : 'Create project'}
            </Button>
          )}
        </form.Subscribe>
      </form>
    </Screen>
  )
}
