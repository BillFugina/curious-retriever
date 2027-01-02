import { useMutation } from '@tanstack/react-query'
import type { z } from 'zod'
import { useState, type ChangeEvent } from 'react'
import { ErrorNote } from '@/components/screen'
import { Button } from '@/components/ui/button'
import { ACCEPTED_FILES, readPicked } from '@/lib/read-file'
import { api } from '@/lib/trpc'
import { at, problemWith, useStep } from '@/pages/client/interview-step'
import type { Asked, Question } from '@/pages/client/set-aside'
import type { fileInput } from '../../../server/inputs'

export function Files({
  id,
  view,
  asked,
  busy,
  setFiling,
}: {
  id: string
  view: Question
  asked: Asked
  busy: boolean
  setFiling: (now: boolean) => void
}) {
  const step = useStep(id)
  const attach = useMutation({
    ...step,
    mutationFn: (file: z.infer<typeof fileInput>) =>
      api.client.attach.mutate({ ...at(id), question: asked.number, file }),
  })
  const remove = useMutation({
    ...step,
    mutationFn: (fileId: string) => api.client.removeFile.mutate({ ...at(id), fileId }),
  })
  const changes = view.kind === 'changes'
  const [problem, setProblem] = useState<string | null>(null)

  const onSettled = () => setFiling(false)

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0]
    event.target.value = ''
    if (!picked) return
    setProblem(null)
    setFiling(true)
    const read = await readPicked(picked)
    if ('file' in read) return attach.mutate(read.file, { onSettled })
    setFiling(false)
    setProblem(read.problem)
  }

  return (
    <div className="flex flex-col gap-2">
      {asked.files.map((file) => (
        <div key={file.id} className="flex flex-wrap items-center justify-between gap-x-4">
          <span className="min-w-0 break-words">{file.name}</span>
          <Button
            type="button"
            variant="link"
            aria-label={`Remove ${file.name}`}
            disabled={busy}
            onClick={() => {
              setFiling(true)
              remove.mutate(file.id, { onSettled })
            }}
          >
            Remove
          </Button>
        </div>
      ))}
      <label className="flex min-h-11 cursor-pointer flex-col justify-center">
        <span className="font-bold text-link">
          {attach.isPending ? 'Attaching…' : changes ? 'Attach a picture or file' : 'Attach a blank example'}
        </span>
        <span className="text-sm leading-5 text-muted-foreground">
          {changes
            ? 'A screenshot, PDF or text file that shows what you mean. No real records.'
            : 'A PDF, picture or text file of a form or document. No real records.'}
        </span>
        <input
          type="file"
          className="sr-only"
          accept={ACCEPTED_FILES}
          disabled={busy}
          onChange={(event) => void pick(event)}
        />
      </label>
      <ErrorNote message={problem ?? problemWith(attach.error) ?? problemWith(remove.error)} />
    </div>
  )
}
