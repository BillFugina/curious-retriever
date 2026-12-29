import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { TextAreaField } from '@/components/form-fields'
import { LoadProblem } from '@/components/load-problem'
import { ErrorNote, Screen } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { submitting } from '@/lib/submitting'
import { trpc } from '@/lib/trpc'
import { settleInput } from '../../../server/inputs'

/** The owner's own answer to an open question or a disagreement. */
export function Answer() {
  const { id = '', ref = '' } = useParams()
  const queries = useQueryClient()
  const navigate = useNavigate()
  const detail = useQuery(trpc.owner.project.queryOptions({ id }))
  const found = useQuery(trpc.owner.interview.queryOptions({ id }))
  const save = useMutation(
    trpc.owner.answerOpen.mutationOptions({
      onSuccess: (next) => queries.setQueryData(trpc.owner.interview.queryKey({ id }), next),
    }),
  )
  // It opens from far down a list, so start at its top.
  useEffect(() => window.scrollTo(0, 0), [])

  const back = `/projects/${id}?tab=interview`
  const form = useForm({
    defaultValues: { text: '' },
    validators: { onSubmit: settleInput },
    onSubmit: async ({ value }) => {
      const saved = await save.mutateAsync({ id, ref, ...value }).then(
        () => true,
        () => false,
      )
      if (saved) await navigate(back, { state: { answered: true } })
    },
  })

  if (detail.isPending || found.isPending) return <Screen title="One moment…" />
  if (detail.isError) return <LoadProblem error={detail.error} retry={() => detail.refetch()} />
  if (found.isError) return <LoadProblem error={found.error} retry={() => found.refetch()} />

  const who = detail.data.project.clientName || 'your client'
  const item = found.data.toSortOut.find((i) => i.ref === ref)
  const allProjects = (
    <Button variant="link" asChild>
      <Link to="/">All projects</Link>
    </Button>
  )

  if (!item) {
    return (
      <Screen title="That one is settled" action={allProjects}>
        <Button asChild>
          <Link to={back}>Back to the interview</Link>
        </Button>
      </Screen>
    )
  }

  return (
    <Screen
      title="Answer it yourself"
      hint={`For what you know better than ${who}, or have settled with them.`}
      action={allProjects}
    >
      <div className="rounded-control bg-track/40 px-4.5 py-3">
        <span className="text-sm font-extrabold text-link">
          {item.kind === 'conflict' ? 'Answers disagree' : 'Open question'}
        </span>
        <p className="leading-6 break-words">{item.text}</p>
      </div>
      <form noValidate className="flex flex-col gap-4.5" onSubmit={submitting(() => form.handleSubmit())}>
        <form.Field name="text">
          {(field) => (
            <TextAreaField
              field={field}
              label="Your answer"
              help={`This can go into the document, so ${who} may read it there.${
                found.data.stage === 'finished' ? ' If it’s already written, this goes into the next version.' : ''
              }`}
            />
          )}
        </form.Field>
        <ErrorNote message={save.error?.message} />
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save answer'}
        </Button>
        <Button variant="link" asChild>
          <Link to={back}>Cancel</Link>
        </Button>
      </form>
    </Screen>
  )
}
