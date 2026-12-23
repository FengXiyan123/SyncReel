import { expect, it } from 'vitest'
import { DanmakuTrack, defaults } from '../src/danmaku.ts'
import { plainText, receive, since, type Entry } from '../src/messages.ts'
import { clientMessage } from '../src/protocol.ts'

const memberId = crypto.randomUUID()
const itemId = crypto.randomUUID()
function cue(seq: number, positionSec: number) {
  return { seq, positionSec, memberId, itemId, kind: 'danmaku' as const,
    id: crypto.randomUUID(), name: '甲', text: `第${seq}条`, sentAt: Date.now() }
}

it('validates single-line text and never accepts client-supplied author or sequence', () => {
  for (const text of [' ', '\u200b', '\ud800', 'a\nb', 'a'.repeat(161), 'a\u202eb']) {
    expect(plainText.safeParse(text).success).toBe(false)
  }
  const post = { type: 'CHAT', sessionId: crypto.randomUUID(), opId: crypto.randomUUID(), text: ' <b>🎬</b> ' }
  expect(clientMessage.parse(post)).toMatchObject({ text: '<b>🎬</b>' })
  expect(clientMessage.safeParse({ ...post, memberId, seq: 20 }).success).toBe(false)
})

it('merges a resume delta once, drops evicted IDs and applies expiry without another post', () => {
  const [a, b, c] = [cue(1, 0), cue(2, 0), cue(3, 10)]
  const old = { cursor: 2, entries: [a, b] }
  const log = { cursor: 3, entries: [b, c] }
  const delta = since(log, 2)
  expect(delta.entries).toEqual([c])
  expect(receive(receive(old, delta), delta)).toEqual(log)
  expect(receive(log, since({ cursor: 3, entries: [] }, 3)).entries).toEqual([])
})

it('freezes and scales with media time, skips seeks, replays on rewind and isolates queue IDs', () => {
  const entries: Entry[] = [cue(1, 10), { ...cue(2, 10), itemId: crypto.randomUUID() }, cue(3, 14)]
  const track = new DanmakuTrack(itemId, 0)
  const frame = (time: number) => track.frame(entries, time, 300, defaults)
  expect(frame(9)).toEqual([])
  const halfway = frame(13)
  expect(halfway).toMatchObject([{ text: '第1条', progress: 0.5 }])
  expect(frame(13)).toEqual(halfway)
  expect(frame(21)).toEqual([])
  expect(frame(12)).toEqual([])
  expect(new DanmakuTrack(itemId, 15).frame(entries, 15, 300, defaults)).toEqual([])
  expect(new DanmakuTrack(itemId, 9).frame(entries, 13, 300, defaults)).toEqual(halfway)
})

it('caps lanes by height and density, suppresses blocked authors and never queues overflow', () => {
  const entries = [cue(1, 0), cue(2, 1), cue(3, 2)]
  const track = new DanmakuTrack(itemId, 0)
  expect(track.frame(entries, 2, 100, defaults)).toHaveLength(1)
  expect(track.frame(entries, 6, 500, defaults)).toHaveLength(0)
  for (const prefs of [{ enabled: false }, { blocked: [memberId] }]) {
    expect(new DanmakuTrack(itemId, 0).frame(entries, 2, 500, { ...defaults, ...prefs })).toEqual([])
  }
  expect(new DanmakuTrack(itemId, 0).frame(entries, 2, 500, { ...defaults, density: 2 })).toHaveLength(2)
})
