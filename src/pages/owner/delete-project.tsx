import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { ErrorNote } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { projectLabels } from '@/lib/project-status'
import { trpc } from '@/lib/trpc'

type Project = { id: string; name: string; clientName: string; clientEmail: string }

/** What a delete takes with it, said before the second press. It can't be undone. */
export function DeleteWarning({ project, answered }: { project: Project; answered: number }) {
  const who = project.clientName || 'your client'
  return (
    <>
      <h2 className="text-xl font-bold break-words">Delete {projectLabels(project)[0]}?</h2>
      {answered > 0 && (
        <p className="leading-6 font-bold break-words">
          {who.charAt(0).toUpperCase() + who.slice(1)} has given {answered} {answered === 1 ? 'answer' : 'answers'}.
        </p>
      )}
      <p className="leading-6">
        This removes the interview, the documents, your notes, any uploaded files and its alerts. You can’t undo it.
      </p>
      <p className="leading-6 break-words text-muted-foreground">
        The sign-in for {project.clientEmail} goes too, unless another project uses that address.
      </p>
    </>
  )
}

export function DeleteProject({ project, answered }: { project: Project; answered: number }) {
  const [asked, setAsked] = useState(false)
  const queries = useQueryClient()
  const navigate = useNavigate()
  const remove = useMutation(
    trpc.owner.deleteProject.mutationOptions({
      onSuccess: async () => {
        await navigate('/', { replace: true })
        // Dropped, not reloaded: the list mustn't show it again, and there is nothing left to ask about it.
        queries.removeQueries(trpc.owner.project.queryFilter())
        queries.removeQueries(trpc.owner.interview.queryFilter())
        queries.removeQueries(trpc.owner.projects.queryFilter())
        queries.removeQueries(trpc.owner.agent.queryFilter())
        queries.removeQueries(trpc.owner.trials.queryFilter())
      },
    }),
  )

  if (!asked) {
    return (
      <Button variant="link" className="mt-6 self-start text-destructive" onClick={() => setAsked(true)}>
        Delete project
      </Button>
    )
  }
  return (
    <section className="mt-6 flex flex-col gap-3 rounded-control border-2 border-destructive p-4">
      <DeleteWarning project={project} answered={answered} />
      <ErrorNote message={remove.error?.message} />
      <Button
        variant="outline"
        className="border-destructive text-destructive"
        disabled={remove.isPending}
        onClick={() => remove.mutate({ id: project.id })}
      >
        {remove.isPending ? 'Deleting…' : 'Delete it for good'}
      </Button>
      {/* The safe press has the focus, so a second Enter keeps the project. */}
      <Button variant="link" autoFocus disabled={remove.isPending} onClick={() => setAsked(false)}>
        Keep it
      </Button>
    </section>
  )
}
