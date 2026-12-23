import { z } from 'zod'
import { history } from './messages.ts'

export class Clock {
  private samples: { rtt: number; offset: number }[] = []

  sample(sent: number, received: number, server: number) {
    this.samples.push({ rtt: received - sent, offset: server - (sent + received) / 2 })
    if (this.samples.length > 8) this.samples.shift()
  }

  at(local: number) {
    const best = this.samples.reduce((a, b) => a.rtt < b.rtt ? a : b)
    return local + best.offset
  }
}

export const localUrl = z.string().trim().max(8192).refine(value => {
  if (!/^https:\/\//i.test(value) || !URL.canParse(value)) return false
  const url = new URL(value)
  return !url.username && !url.password && !/^#(?:t|xywh)=/i.test(url.hash)
}, '请填写可直接播放的 HTTPS 视频地址')

export function youtubeId(value: string) {
  if (!URL.canParse(value)) return
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return
  const host = url.hostname.replace(/^(www|m)\./, '')
  const id = host === 'youtu.be' ? url.pathname.slice(1) :
    host === 'youtube.com' ? (url.pathname === '/watch' ? url.searchParams.get('v') :
      url.pathname.match(/^\/(?:embed|shorts)\/([^/]+)$/)?.[1]) : undefined
  return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : undefined
}

// Never transmit the original watch URL's tracking or access parameters.
export const mediaUrl = localUrl.transform(value => {
  const id = youtubeId(value)
  return id ? `https://youtu.be/${id}` : value
}).refine(value => !/[?#]/.test(value))

export const queue = z.object({
  queueRevision: z.int().nonnegative(),
  autoplay: z.boolean(),
  items: z.array(z.object({
    itemId: z.uuid(), url: mediaUrl, addedBy: z.uuid().optional(),
  })).max(50),
})
export type Queue = z.infer<typeof queue>

const seconds = z.number().nonnegative()
export const rates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const
const rate = z.literal(rates)
export const checkpoint = z.strictObject({
  history: history.optional(),
  id: z.uuid(), inviteDigest: z.string().regex(/^[a-f0-9]{64}$/),
  hostOnly: z.boolean(), strict: z.boolean(), queue, itemId: z.uuid().nullable(),
  duration: seconds, positionSec: seconds, rate, expiresAt: z.int().positive(),
}).refine(c => c.positionSec <= c.duration &&
  (c.itemId ? c.queue.items.some(i => i.itemId === c.itemId) : !c.duration))
export const action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('PLAY') }),
  z.strictObject({ type: z.literal('PAUSE') }),
  z.strictObject({ type: z.literal('SEEK'), value: seconds }),
  z.strictObject({ type: z.literal('RATE'), value: rate }),
])
export type Action = z.infer<typeof action>

export const snapshot = z.object({
  sessionId: z.uuid(),
  itemId: z.uuid().nullable(),
  queue: queue.optional(),
  mediaId: z.uuid(),
  revision: z.int().nonnegative(),
  round: z.int().nonnegative(),
  url: z.union([mediaUrl, z.literal('')]),
  duration: seconds,
  positionSec: seconds,
  serverTimeMs: seconds,
  rate,
  intent: z.enum(['play', 'pause']),
  phase: z.enum(['empty', 'loading', 'playing', 'waiting', 'paused', 'ended']),
}).refine(s => s.phase === 'empty'
  ? !s.url && s.itemId === null && !s.duration && !s.positionSec && s.intent === 'pause'
  : !!s.url && !!s.itemId && s.positionSec <= s.duration &&
  (s.phase === 'loading' ? s.duration === 0 :
    s.duration > 0 && (s.phase === 'playing' || s.phase === 'waiting') === (s.intent === 'play')))
export type Snapshot = z.infer<typeof snapshot>

export function positionAt(s: Snapshot, serverNow: number) {
  const elapsed = s.phase === 'playing' ? Math.max(0, serverNow - s.serverTimeMs) / 1000 : 0
  return Math.min(s.duration, s.positionSec + elapsed * s.rate)
}

// A direct room operation and a periodic drift check use different thresholds.
// Rate correction is local only; never publish the temporary speed as an intent.
export function alignment(drift: number, rate: number, immediate: boolean, canSeek: boolean, correctSpeed: boolean) {
  const seek = canSeek && Math.abs(drift) > (immediate ? 0.05 : 0.8)
  const correction = !seek && correctSpeed && Math.abs(drift) > 0.1 ? Math.sign(drift) * 0.04 : 0
  return { seek, rate: rate * (1 + correction) }
}

export function isNewer(current: Snapshot, next: Snapshot) {
  return next.sessionId === current.sessionId && next.revision > current.revision
}

export function selectMedia(url: string, now: number, previous?: Snapshot): Snapshot {
  return {
    sessionId: previous?.sessionId ?? crypto.randomUUID(),
    itemId: url ? crypto.randomUUID() : null,
    mediaId: crypto.randomUUID(),
    revision: (previous?.revision ?? 0) + 1,
    round: (previous?.round ?? 0) + 1,
    url, serverTimeMs: now, duration: 0, positionSec: 0, rate: 1,
    intent: previous || !url ? 'pause' : 'play',
    phase: url ? 'loading' : 'empty',
  }
}

export function loaded(s: Snapshot, duration: number, now: number): Snapshot {
  if (s.phase !== 'loading' || !Number.isFinite(duration) || duration <= 0) return s
  return { ...s, duration, phase: s.intent === 'play' ? 'playing' : 'paused',
    serverTimeMs: now, revision: s.revision + 1 }
}

// Re-anchor only on the authority. Seeking never doubles as a play/pause command.
export function advance(s: Snapshot, command: Action | null, now: number): Snapshot {
  if (s.phase === 'loading' || s.phase === 'empty') return s
  let positionSec = positionAt(s, now)
  let intent = s.intent
  let round = s.round
  if (command?.type === 'SEEK') {
    positionSec = Math.min(command.value, s.duration)
    round++
  } else if (command?.type === 'PLAY') {
    intent = 'play'
    if (positionSec >= s.duration) {
      positionSec = 0
      round++
    }
  } else if (command?.type === 'PAUSE') {
    intent = 'pause'
  }
  const ended = positionSec >= s.duration
  const waiting = s.phase === 'waiting' && round === s.round
  return { ...s, revision: s.revision + 1, round, positionSec, serverTimeMs: now,
    rate: command?.type === 'RATE' ? command.value : s.rate,
    intent: ended ? 'pause' : intent,
    phase: ended ? 'ended' : intent === 'pause' ? 'paused' : waiting ? 'waiting' : 'playing' }
}

export function setWaiting(state: Snapshot, wait: boolean, now: number): Snapshot {
  if (state.phase !== (wait ? 'playing' : 'waiting')) return state
  const next = advance(state, null, now)
  return next.phase === 'ended' ? next : { ...next, phase: wait ? 'waiting' : 'playing' }
}
