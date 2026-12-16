import { describe, expect, it } from 'vitest'
import { advance, isNewer, loaded, mediaUrl, positionAt, selectMedia, snapshot, Clock } from '../src/timeline.ts'

const url = 'https://media.test/play.mp4'
const playing = loaded(selectMedia(url, 0), 480, 100)

describe('the authoritative timeline', () => {
  it('settles elapsed time before changing rate and never advances a paused clock', () => {
    const fast = advance(playing, { type: 'RATE', value: 2 }, 10100)
    expect(positionAt(fast, 15100)).toBe(20)
    const paused = advance(fast, { type: 'PAUSE' }, 15100)
    const slow = advance(paused, { type: 'RATE', value: 0.5 }, 20100)
    expect(positionAt(slow, 30100)).toBe(20)
    expect(positionAt(advance(slow, { type: 'PLAY' }, 30100), 32100)).toBe(21)
    expect(snapshot.safeParse({ ...slow, rate: 0 }).success).toBe(false)
  })
  it('anchors each item to server time and prefers low latency clock samples', () => {
    expect(playing.serverTimeMs).toBe(100)
    expect(selectMedia(url, 10, playing).itemId).not.toBe(playing.itemId)
    const clock = new Clock()
    clock.sample(0, 20, 510)
    clock.sample(20, 120, 580)
    expect(clock.at(200)).toBe(700)
  })
  it('keeps paused seeks stationary and uses the new anchor when resumed', () => {
    const paused = advance(playing, { type: 'PAUSE' }, 30100)
    const seek = advance(paused, { type: 'SEEK', value: 120 }, 35000)
    expect(positionAt(paused, 36000)).toBe(30)
    expect(positionAt(seek, 39000)).toBe(120)
    expect(seek.round).toBe(paused.round + 1)
    const resumed = advance(seek, { type: 'PLAY' }, 40000)
    expect(positionAt(resumed, 39000)).toBe(120)
    expect(positionAt(resumed, 340000)).toBe(420)
  })

  it('bounds the end, replays from zero, and preserves the intent on a playing seek', () => {
    const seek = advance(playing, { type: 'SEEK', value: 472 }, 5000)
    expect(positionAt(seek, 6000)).toBe(473)
    const end = advance(seek, null, 20000)
    expect(end.phase).toBe('ended')
    expect(positionAt(advance(end, { type: 'PLAY' }, 21000), 22000)).toBe(1)
  })

  it('rejects stale snapshots across media changes and room restarts', () => {
    const next = loaded(selectMedia(url, 500, playing), 60, 600)
    expect(next.mediaId).not.toBe(playing.mediaId)
    expect(next.phase).toBe('paused')
    expect(isNewer(playing, next)).toBe(true)
    expect(isNewer(next, playing)).toBe(false)
    expect(isNewer(next, next)).toBe(false)
    expect(isNewer(selectMedia(url, 0), next)).toBe(false)
  })

  it('rejects unsafe sources and impossible timestamps before touching a player', () => {
    for (const url of ['http://example.org/file', 'javascript:void(0)', 'https://user@example.org', 'data:,']) {
      expect(mediaUrl.safeParse(url).success).toBe(false)
    }
    for (const positionSec of [NaN, -1, Infinity, 481]) {
      expect(snapshot.safeParse({ ...playing, positionSec }).success).toBe(false)
    }
  })
})
