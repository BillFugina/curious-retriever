import { useForm } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { TextAreaField } from '@/components/form-fields'
import { LoadProblem } from '@/components/load-problem'
import { Remove } from '@/components/remove'
import { ErrorNote, Screen, Section } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { submitting } from '@/lib/submitting'
import { trpc } from '@/lib/trpc'
import type { AskAbout, Interview } from '@/pages/owner/overview'
import { questionInput } from '../../../server/inputs'

function hint(stage: Interview['stage'], who: string) {
  if (stage === 'finished') return 'The interview is over, so this is asked only if you ask for another round.'
  if (stage === 'none') return `The interviewer asks it in its own words once ${who} has started.`
  return `The interviewer asks it in its own words, the next time ${who} answers or comes back.`
}

/** Something the owner wants the interview to find out, and what is still waiting. */
export function Ask() {
  const { id = '' } = useParams()
  const about = (useLocation().state ?? {}) as AskAbout
  const queries = useQueryClient()
  const detail = useQuery(trpc.owner.project.queryOptions({ id }))
  const found = useQuery(trpc.owner.interview.queryOptions({ id }))
  const onSuccess = (next: Interview) => queries.setQueryData(trpc.owner.interview.queryKey({ id }), next)
  const add = useMutation(trpc.owner.addQuestion.mutationOptions({ onSuccess }))
  const remove = useMutation(trpc.owner.removeQuestion.mutationOptions({ onSuccess }))
  const [added, setAdded] = useState(false)
  // It opens from far down a list, so start at its top.
  useEffect(() => window.scrollTo(0, 0), [])

  const form = useForm({
    defaultValues: { text: about.text ?? '', topic: about.topic ?? '' },
    // The form always has a topic, blank or not.
    validators: { onSubmit: questionInput.required() },
    onSubmit: async ({ value }) => {
      setAdded(false)
      const saved = await add.mutateAsync({ id, ...value }).then(
        () => true,
        () => false,
      )
      if (!saved) return
      form.reset({ text: '', topic: '' })
      setAdded(true)
    },
  })

  if (detail.isPending || found.isPending) return <Screen title="One moment…" />
  if (detail.isError) return <LoadProblem error={detail.error} retry={() => detail.refetch()} />
  if (found.isError) return <LoadProblem error={found.error} retry={() => found.refetch()} />

  const who = detail.data.project.clientName || 'your client'
  const { stage, waiting } = found.data
  const back = `/projects/${id}?tab=interview`
  return (
    <Screen
      title={`Ask ${who} something`}
      hint={hint(stage, who)}
      action={
        <Button variant="link" asChild>
          <Link to="/">All projects</Link>
        </Button>
      }
    >
      <form noValidate className="flex flex-col gap-4.5" onSubmit={submitting(() => form.handleSubmit())}>
        {about.topic && !added && <p className="leading-6 font-bold break-words">About: {about.topic}</p>}
        <form.Field name="text">
          {(field) => (
            <TextAreaField
              field={field}
              label="What do you need to know?"
              help={`${detail.data.project.clientName || 'Your client'} will be asked this, so write nothing you wouldn’t say to them.`}
            />
          )}
        </form.Field>
        <ErrorNote message={add.error?.message} />
        {added && (
          <p role="status" className="leading-6 font-bold">
            Added.
          </p>
        )}
        <Button type="submit" disabled={add.isPending}>
          {add.isPending ? 'Adding…' : 'Add question'}
        </Button>
        <Button variant="link" asChild>
          <Link to={back}>{added ? 'Back to the interview' : 'Cancel'}</Link>
        </Button>
      </form>
      {waiting.length > 0 && (
        <Section title="Waiting to be asked">
          <ul className="flex flex-col gap-2.5">
            {waiting.map((question) => (
              <li key={question.id} className="rounded-control border-2 border-input px-4 pt-3 pb-1">
                <p className="leading-6 break-words whitespace-pre-wrap">{question.text}</p>
                <Remove
                  what={question.text}
                  disabled={remove.isPending}
                  onRemove={() => remove.mutate({ id, questionId: question.id })}
                />
              </li>
            ))}
          </ul>
          <ErrorNote message={remove.error?.message} />
        </Section>
      )}
    </Screen>
  )
}
