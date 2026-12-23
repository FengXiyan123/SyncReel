import { z } from 'zod'

export const historyLimit = 100
export const historyLifetime = 24 * 60 * 60_000
export const textLimit = 160
export const nickname = z.string().trim().min(1).max(20).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u)
export const plainText = z.string().trim().min(1).max(textLimit)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+$/u)
  .refine(text => !/\p{Cs}/u.test(text) && /[^\s\p{Cf}]/u.test(text))

const identity = { id: z.uuid(), seq: z.int().positive(), sentAt: z.int().min(0).max(8.64e15) }
const base = { ...identity, text: plainText }
const author = { memberId: z.uuid(), name: nickname }
export const entry = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('system') }),
  z.strictObject({ ...base, ...author, kind: z.literal('chat') }),
  z.strictObject({ ...base, ...author, kind: z.literal('danmaku'), itemId: z.uuid(), positionSec: z.number().nonnegative() }),
])
export type Entry = z.infer<typeof entry>
export type Post = Omit<Extract<Entry, { kind: 'chat' }>, keyof typeof identity>
  | Omit<Extract<Entry, { kind: 'danmaku' }>, keyof typeof identity>
export const history = z.strictObject({
  cursor: z.int().nonnegative(), entries: z.array(entry).max(historyLimit),
})
export type History = z.infer<typeof history>
export const batch = history.extend({ first: z.int().positive() })
export type Batch = z.infer<typeof batch>

// "first" also advances on expiry, even if no new message was sent.
export function since(log: History, cursor: number): Batch {
  return { cursor: log.cursor, first: log.entries[0]?.seq ?? log.cursor + 1,
    entries: log.entries.filter(item => item.seq > cursor) }
}

export function receive(log: History, update: Batch): History {
  if (update.cursor < log.cursor) return log
  const entries = log.entries.filter(item => item.seq >= update.first)
  const ids = new Set(entries.map(item => item.id))
  for (const item of update.entries) {
    if (item.seq <= log.cursor || item.seq < update.first || ids.has(item.id)) continue
    ids.add(item.id)
    entries.push(item)
  }
  return { cursor: update.cursor, entries: entries.slice(-historyLimit) }
}
