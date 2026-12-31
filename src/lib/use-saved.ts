import { useQuery } from '@tanstack/react-query'
import { trpc } from '@/lib/trpc'
import { answerText } from '../../server/inputs'

type Sent = { question: number; text: string; choice: string }
type Stored = { draft: string; choice: string; answer: string | null } | null

/** How long between looks, until the words turn up. */
const LOOK_MS = 1000
/** The words are stored early on or not at all, so it doesn't look for long. */
const GIVE_UP_MS = 30 * 1000

/**
 * Whether the server has the answer on its way, sent at `since`. Its reply only
 * comes once the next question is thought of, so this asks in the meantime.
 * Without a yes, whether it's saved isn't known.
 */
export function useSaved(id: string, sent: Sent | undefined, since: number) {
  const has = ({ data, dataUpdatedAt }: { data?: Stored; dataUpdatedAt: number }) =>
    // An earlier look, before this was sent, says nothing about it.
    Boolean(sent && data && dataUpdatedAt >= since) &&
    // As typed, until the answer is settled. After that, as one text.
    ((data!.draft === sent!.text && data!.choice === sent!.choice) ||
      data!.answer === answerText({ choice: sent!.choice, text: sent!.text }))
  const look = useQuery({
    ...trpc.client.stored.queryOptions({ id, question: sent?.question ?? 0 }),
    enabled: Boolean(sent),
    refetchInterval: (query) => (has(query.state) || Date.now() - since > GIVE_UP_MS ? false : LOOK_MS),
    // The next look is soon enough.
    retry: false,
  })
  return has(look)
}
