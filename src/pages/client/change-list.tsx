import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { inferRouterOutputs } from '@trpc/server'
import { useState, type FormEvent } from 'react'
import { PartLines } from '@/components/part-lines'
import { ErrorNote, Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { trpc } from '@/lib/trpc'
import { Working } from '@/pages/client/working'
import { LIMITS } from '../../../server/inputs'
import { partTitle, type Line } from '../../../server/parts'
import type { AppRouter } from '../../../server/router'

type ClientDocument = inferRouterOutputs<AppRouter>['client']['document']
type Written = Extract<ClientDocument, { stage: 'written' }>

/** Lines have no ids, so each is known by its words, with a number where two read the same. */
function keyed(lines: Line[]) {
  const seen = new Map<string, number>()
  return lines.map((line) => {
    const words = JSON.stringify([line.label, line.text])
    const n = seen.get(words) ?? 0
    seen.set(words, n + 1)
    return { id: `${words}#${n}`, line }
  })
}

/** What a screen reader hears while an item is moved. */
function announcements(ids: UniqueIdentifier[]): Announcements {
  const at = (id: UniqueIdentifier) => `number ${ids.indexOf(id) + 1} of ${ids.length}`
  return {
    onDragStart: ({ active }) => `Picked up ${at(active.id)}.`,
    onDragOver: ({ over }) => (over ? `Now at ${at(over.id)}.` : undefined),
    onDragEnd: ({ over }) => (over ? `Put down at ${at(over.id)}.` : 'Put back.'),
    onDragCancel: () => 'Put back.',
  }
}

function Words({ line }: { line: Line }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col break-words">
      <span className="text-[13px] leading-5 font-extrabold text-link">
        {[line.label, line.changed && 'New or changed'].filter(Boolean).join(' · ')}
      </span>
      <span className="leading-6">{line.text}</span>
    </span>
  )
}

const rank = 'w-6 shrink-0 text-[17px] font-extrabold text-link'
const DOTS = [8, 16].flatMap((x) => [6, 12, 18].map((y) => ({ x, y })))

/**
 * One change. Drag it by its dots, or use the keyboard on them: space, arrows,
 * space. A tap on the dots offers the same moves as two buttons.
 */
function Item({
  id,
  line,
  number,
  total,
  open,
  toggle,
  move,
}: {
  id: string
  line: Line
  number: number
  total: number
  open: boolean
  toggle: () => void
  move: (to: number) => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id,
  })
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={
        isDragging
          ? 'relative z-10 -mx-2 rounded-control border-2 border-ring bg-background px-1.5 py-1.5 shadow-lg'
          : 'border-b border-track py-2'
      }
    >
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className={rank}>
          {number}
        </span>
        <Words line={line} />
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Move number ${number}: ${line.text}`}
          aria-expanded={open}
          onClick={toggle}
          className="flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
            {DOTS.map(({ x, y }) => (
              <circle key={`${x}-${y}`} cx={x} cy={y} r="2" />
            ))}
          </svg>
        </button>
      </div>
      {open && (
        <div className="flex justify-end gap-x-6">
          <Button variant="link" disabled={number === 1} onClick={() => move(number - 2)}>
            Move up
          </Button>
          <Button variant="link" disabled={number === total} onClick={() => move(number)}>
            Move down
          </Button>
        </div>
      )}
    </li>
  )
}

/** The changes, in an order the client can set. */
function Ranked({ lines, move }: { lines: Line[]; move: (from: number, to: number) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const sensors = useSensors(
    // A few pixels before it counts as a drag, so a tap stays a tap.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const items = keyed(lines)
  const ids = items.map((i) => i.id)
  const dropped = ({ active, over }: DragEndEvent) => {
    if (over && over.id !== active.id) move(ids.indexOf(String(active.id)), ids.indexOf(String(over.id)))
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={() => setOpen(null)}
      onDragEnd={dropped}
      accessibility={{
        announcements: announcements(ids),
        screenReaderInstructions: {
          draggable: 'To move it, press space, use the up and down arrows, then press space again.',
        },
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ol className="flex flex-col">
          {items.map((item, i) => (
            <Item
              key={item.id}
              id={item.id}
              line={item.line}
              number={i + 1}
              total={items.length}
              open={open === item.id}
              toggle={() => setOpen(open === item.id ? null : item.id)}
              move={(to) => {
                move(i, to)
                // The item keeps its buttons, so it can be pressed up several places.
                setOpen(item.id)
              }}
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  )
}

function Fixed({ lines }: { lines: Line[] }) {
  return (
    <ol className="flex flex-col">
      {keyed(lines).map((item, i) => (
        <li key={item.id} className="flex items-center gap-3 border-b border-track py-2">
          <span aria-hidden="true" className={rank}>
            {i + 1}
          </span>
          <Words line={item.line} />
        </li>
      ))}
    </ol>
  )
}

/** After an interview about changes: the client orders the list and says it's theirs. */
export function ChangeList({ id, view, leave }: { id: string; view: Written; leave: () => void }) {
  const queries = useQueryClient()
  const onSuccess = (next: ClientDocument) => queries.setQueryData(trpc.client.document.queryKey({ id }), next)
  const onError = () => queries.invalidateQueries(trpc.client.document.queryFilter({ id }))
  // One at a time, in the order they were made, so a later move can't be overtaken.
  const order = useMutation(
    trpc.client.orderChanges.mutationOptions({ onSuccess, onError, scope: { id: `order-${id}` } }),
  )
  const check = useMutation(trpc.client.checkList.mutationOptions({ onSuccess, onError }))
  const fix = useMutation(trpc.client.fixPart.mutationOptions({ onSuccess, onError }))
  const [fixing, setFixing] = useState(false)
  const [text, setText] = useState('')
  const [missing, setMissing] = useState(false)
  const [said, setSaid] = useState('')

  const changes = view.parts.find((p) => p.key === 'changes')!
  // While a move is being saved, the screen shows where they put it.
  const lines = order.isPending ? (order.variables.lines as Line[]) : changes.lines
  const others = view.parts.filter((p) => p.key !== 'changes' && (p.key === 'keep' || p.lines.length))
  const checked = view.parts.every((p) => p.checked)
  const { ownerName, signedOff } = view

  const move = (from: number, to: number) => {
    setSaid(`Moved to number ${to + 1}.`)
    check.reset()
    order.mutate({ id, version: view.version, lines: arrayMove(lines, from, to) })
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!text.trim()) return setMissing(true)
    setMissing(false)
    fix.mutate(
      { id, version: view.version, key: 'changes', correction: text },
      {
        onSuccess: () => {
          setFixing(false)
          setText('')
          order.reset()
        },
      },
    )
  }

  if (fix.isPending) return <Working title="Updating your list…" note="This can take a minute." saved={text} />

  return (
    <Screen
      title={
        signedOff
          ? `${ownerName} has signed it off`
          : checked
            ? 'You’ve confirmed your list'
            : 'Your changes, most important first'
      }
      hint={
        signedOff
          ? 'There’s nothing else to do here. You can still read your list.'
          : checked
            ? `${ownerName} reads it next. Until ${ownerName} signs it off, you can still move things or change them.`
            : 'Drag an item by its dots to move it.'
      }
      action={
        signedOff || checked ? (
          <SignOut />
        ) : (
          <Button variant="link" onClick={leave}>
            Save and exit
          </Button>
        )
      }
    >
      {!lines.length ? (
        <p className="leading-6 text-muted-foreground">No changes were noted.</p>
      ) : signedOff ? (
        <Fixed lines={lines} />
      ) : (
        <Ranked lines={lines} move={move} />
      )}
      <p role="status" className="sr-only">
        {said}
      </p>
      {others.map((part) => (
        <section key={part.key} className="flex flex-col gap-2">
          <h2 className="font-bold">{partTitle(part.key)}</h2>
          <PartLines lines={part.lines} />
        </section>
      ))}
      <ErrorNote message={order.error?.message ?? check.error?.message ?? fix.error?.message} />
      {signedOff ? null : fixing ? (
        <form noValidate className="flex flex-col gap-3" onSubmit={submit}>
          <label className="flex flex-col gap-2">
            <span className="text-base font-bold">What’s wrong or missing?</span>
            <Textarea
              value={text}
              autoFocus
              maxLength={LIMITS.answer}
              aria-invalid={missing || undefined}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {missing && (
            <p role="alert" className="text-sm leading-5 text-destructive">
              Say what should change.
            </p>
          )}
          <Button type="submit" disabled={order.isPending}>
            {fix.isError ? 'Try again' : 'Update my list'}
          </Button>
          <Button type="button" variant="link" onClick={() => setFixing(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <div className="flex flex-col gap-2">
          {!checked && (
            <Button
              disabled={order.isPending || check.isPending}
              onClick={() =>
                check.mutate({
                  id,
                  version: view.version,
                  parts: view.parts.map(({ key, revision }) => ({ key, revision })),
                })
              }
            >
              {check.isPending ? 'Saving…' : 'Yes, that’s my list'}
            </Button>
          )}
          <Button variant="link" onClick={() => setFixing(true)}>
            Something’s wrong or missing
          </Button>
        </div>
      )}
    </Screen>
  )
}
