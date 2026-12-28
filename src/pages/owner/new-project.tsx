import { useForm } from '@tanstack/react-form'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { TextField } from '@/components/form-fields'
import { ErrorNote, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { trpc } from '@/lib/trpc'
import { projectInput } from '../../../server/inputs'

export function NewProject() {
  const navigate = useNavigate()
  const queries = useQueryClient()
  const create = useMutation(trpc.owner.createProject.mutationOptions())

  const form = useForm({
    defaultValues: { name: '', clientName: '', clientEmail: '' },
    validators: { onSubmit: projectInput },
    onSubmit: async ({ value }) => {
      const created = await create.mutateAsync(value).catch(() => null)
      if (!created) return
      await queries.invalidateQueries(trpc.owner.projects.queryFilter())
      await navigate(`/projects/${created.id}`)
    },
  })

  return (
    <Screen
      title="New project"
      hint="Nothing is sent yet. You add what you know next, then invite them."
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
        <form.Field name="name">{(field) => <TextField field={field} label="Project name" />}</form.Field>
        <form.Field name="clientName">
          {(field) => <TextField field={field} label="Client’s name" autoComplete="off" />}
        </form.Field>
        <form.Field name="clientEmail">
          {(field) => <TextField field={field} label="Client’s email" type="email" autoComplete="off" />}
        </form.Field>
        <ErrorNote message={create.error?.message} />
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? 'Creating…' : 'Create project'}
        </Button>
      </form>
    </Screen>
  )
}
