// GET /plugins/agy-link/events
//
// Single multiplexed incremental SSE stream replacing independent client-side
// short polling loops (`/status` 3s + `/tool-seats` 3s). Pushes delta frames
// only when the serialized payload actually changes, keeping remote tunnels
// and mobile links quiet at idle.
import type { HostServices } from '../../../host/services.ts'
import { subscribeToolSeatUpdates } from '../../../features/orchestration/tool-seats.ts'
import { methodOf, sendJson, type RawRes, type RouteRegistrar } from '../respond.ts'
import { buildStatusPayload } from './status.ts'

type SseRes = RawRes & {
  write?: (chunk: string) => boolean
}

type Closeable = {
  on?: (event: string, cb: () => void) => unknown
}

const STATUS_DIFF_CHECK_MS = 2500
const KEEPALIVE_MS = 25_000

function comparableStatusDigest(payload: Record<string, unknown>): string {
  try {
    const { cacheStats: _c, lastRun: _l, ...rest } = payload
    return JSON.stringify(rest)
  } catch {
    return ''
  }
}

function handleEventsStream(
  services: HostServices,
  req: unknown,
  res: unknown,
  activeStreams: Set<() => void>,
): void {
  if (methodOf(req) !== 'GET') {
    sendJson(res as RawRes, 405, { ok: false, error: 'GET only' })
    return
  }
  const raw = res as SseRes
  if (typeof raw.write !== 'function') {
    sendJson(raw, 200, { ok: true, status: buildStatusPayload(services) })
    return
  }
  try {
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    })
  } catch {
    return
  }

  let closed = false
  let rev = 0
  let lastStatusDigest = ''
  let unsubSeats: (() => void) | null = null
  let unsubRouting: (() => void) | null = null
  let diffTimer: ReturnType<typeof setInterval> | null = null
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null
  let endStream: () => void = () => {}

  const cleanup = (): void => {
    if (closed) return
    closed = true
    activeStreams.delete(endStream)
    if (diffTimer !== null) {
      clearInterval(diffTimer)
      diffTimer = null
    }
    if (keepaliveTimer !== null) {
      clearInterval(keepaliveTimer)
      keepaliveTimer = null
    }
    unsubSeats?.()
    unsubSeats = null
    unsubRouting?.()
    unsubRouting = null
  }

  endStream = (): void => {
    cleanup()
    try {
      raw.end?.()
    } catch {
      // socket already closed
    }
  }

  const sendEvent = (event: string, payload: unknown): void => {
    if (closed) return
    rev += 1
    try {
      raw.write?.(`id: ${rev}\nevent: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
    } catch {
      cleanup()
    }
  }

  const pushStatusIfChanged = (force = false): void => {
    if (closed) return
    try {
      const snapshot = buildStatusPayload(services)
      const digest = comparableStatusDigest(snapshot)
      if (!force && digest !== '' && digest === lastStatusDigest) return
      lastStatusDigest = digest
      sendEvent('status', snapshot)
    } catch {
      // keep stream alive across transient build errors
    }
  }

  activeStreams.add(endStream)
  unsubRouting = typeof services.routingBus?.subscribe === 'function'
    ? services.routingBus.subscribe(() => pushStatusIfChanged(false))
    : null
  unsubSeats = subscribeToolSeatUpdates((run, seats) => {
    if (services.getConfig().showOrchestration === false) return
    sendEvent('tool-seats', { run, seats })
  })

  pushStatusIfChanged(true)
  if (closed) return

  diffTimer = setInterval(() => pushStatusIfChanged(false), STATUS_DIFF_CHECK_MS)
  diffTimer.unref?.()

  keepaliveTimer = setInterval(() => {
    if (closed) return
    try {
      raw.write?.(': keepalive\n\n')
    } catch {
      cleanup()
    }
  }, KEEPALIVE_MS)
  keepaliveTimer.unref?.()

  ;(req as Closeable)?.on?.('close', cleanup)
  ;(res as Closeable)?.on?.('close', cleanup)
}

export function register(reg: RouteRegistrar, services: HostServices): () => void {
  const activeStreams = new Set<() => void>()
  reg({
    kind: 'exact',
    path: '/plugins/agy-link/events',
    handler: (req, res) => handleEventsStream(services, req, res, activeStreams),
  })
  return () => {
    for (const end of [...activeStreams]) end()
    activeStreams.clear()
  }
}
