import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useEffect } from 'react'
import { backoffMs, MAX_STREAM_FAILURES, STREAM_STABLE_MS, streamErrorAction } from '@/lib/live-stream'
import { api, isRefusal, trpc } from '@/lib/trpc'

/** Reload this project and the list after any change. */
export function useRefresh() {
  const queries = useQueryClient()
  return () =>
    Promise.all([
      queries.invalidateQueries(trpc.owner.project.queryFilter()),
      queries.invalidateQueries(trpc.owner.projects.queryFilter()),
      queries.invalidateQueries(trpc.owner.interview.queryFilter()),
    ])
}

/** Changes close together are read once. */
const SETTLE_MS = 300
const RENEW_BEFORE_EXPIRY_MS = 60_000

/**
 * Keeps a project's page current while its client can still change something, by push only: the
 * server says "something changed" through Ably, and what the page shows is read again together.
 * It never polls. Without a key on the server it does nothing.
 *
 * A stream that fails waits longer each time and gives up after a few, and a hidden tab has none.
 * Coming back to a tab reads the page again anyway.
 */
export function useKeepCurrent(id: string, live: boolean) {
  const queries = useQueryClient()
  useEffect(() => {
    if (!live || typeof EventSource === 'undefined') return
    let stopped = false // The page is gone.
    let refused = false // Asking again can't help.
    let resting = false // Too many failures: nothing until the tab is shown again.
    let connecting = false
    let source: EventSource | null = null
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let renewTimer: ReturnType<typeof setTimeout> | undefined
    let stableTimer: ReturnType<typeof setTimeout> | undefined
    let readTimer: ReturnType<typeof setTimeout> | undefined
    let lastEventId: string | undefined
    let failures = 0
    /** Something may have changed with nobody listening, before the first stream or around a hidden tab. */
    let behind = true
    /** The same, after a failure. Read only once a stream stays up, so one that keeps dropping can't loop. */
    let dropped = false

    const readSoon = () => {
      clearTimeout(readTimer)
      readTimer = setTimeout(() => {
        const shown: QueryKey[] = [
          trpc.owner.project.queryKey({ id }),
          trpc.owner.interview.queryKey({ id }),
          trpc.owner.transcript.queryKey({ id }),
          trpc.owner.document.queryKey({ id }),
        ]
        for (const queryKey of shown) void queries.invalidateQueries({ queryKey })
      }, SETTLE_MS)
    }

    const close = () => {
      source?.close()
      source = null
      clearTimeout(renewTimer)
      clearTimeout(stableTimer)
    }

    const hidden = () => document.visibilityState === 'hidden'
    const idle = () => stopped || refused || resting || hidden() || source !== null

    const retry = () => {
      close()
      if (stopped || refused) return
      failures += 1
      dropped = true
      if (failures > MAX_STREAM_FAILURES) {
        resting = true
        return
      }
      clearTimeout(retryTimer)
      retryTimer = setTimeout(() => void connect(), backoffMs(failures))
    }

    const listen = async () => {
      let token: Awaited<ReturnType<typeof api.owner.liveToken.query>>
      try {
        token = await api.owner.liveToken.query({ id })
      } catch (error) {
        if (isRefusal(error)) refused = true
        else retry()
        return
      }
      if (idle()) return
      // Live updates are off on the server.
      if (!token) {
        refused = true
        return
      }

      const params = new URLSearchParams({ channels: token.channel, v: '1.2', accessToken: token.token })
      // Ably sends again what was said while we were away, if it still has it.
      if (lastEventId) params.set('lastEvent', lastEventId)
      const stream = new EventSource(`${token.url}/sse?${params}`)
      source = stream

      stream.onopen = () => {
        if (behind) readSoon()
        behind = false
        clearTimeout(stableTimer)
        stableTimer = setTimeout(() => {
          failures = 0
          if (dropped) readSoon()
          dropped = false
        }, STREAM_STABLE_MS)
      }
      stream.onmessage = (event) => {
        if (event.lastEventId) lastEventId = event.lastEventId
        readSoon()
      }
      // A dropped connection and Ably's own errors both land here. The browser would reconnect
      // with the same token, so close it and decide here.
      stream.onerror = (event) => {
        if (source !== stream) return
        const action = streamErrorAction((event as MessageEvent).data)
        if (action === 'stop') {
          close()
          refused = true
        } else if (action === 'renew') {
          close()
          dropped = true
          void connect()
        } else {
          retry()
        }
      }

      // Change to a fresh token a minute before this one runs out.
      renewTimer = setTimeout(
        () => {
          close()
          if (!lastEventId) behind = true
          void connect()
        },
        Math.max(5_000, token.expires - Date.now() - RENEW_BEFORE_EXPIRY_MS),
      )
    }

    const connect = async () => {
      if (connecting || idle()) return
      connecting = true
      await listen()
      connecting = false
    }

    const onVisibility = () => {
      if (hidden()) {
        clearTimeout(retryTimer)
        close()
        behind = true
        return
      }
      resting = false
      failures = 0
      void connect()
    }
    document.addEventListener('visibilitychange', onVisibility)

    void connect()
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', onVisibility)
      clearTimeout(retryTimer)
      clearTimeout(readTimer)
      close()
    }
  }, [queries, id, live])
}
