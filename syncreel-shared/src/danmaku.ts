import type { Entry } from './messages.ts'

export const defaults = { enabled: true, fontSize: 20, opacity: 90, density: 4, area: 50, blocked: [] as string[] }
export type Preferences = typeof defaults
type Cue = Extract<Entry, { kind: 'danmaku' }>
const lifetime = 6

// One instance per playback round. Only an explicit seek/replay resets the high
// water mark, so small clock corrections cannot replay a cue.
export class DanmakuTrack {
  private itemId: string
  private start: number
  private position: number
  private seen = new Set<string>()
  private active = new Map<number, Cue>()

  constructor(itemId: string, start: number) {
    this.itemId = itemId
    this.start = this.position = start
  }

  frame(entries: Entry[], time: number, height: number, prefs: Preferences) {
    this.position = Math.max(time, this.position)
    const line = Math.ceil(prefs.fontSize * 1.4)
    const rows = Math.min(prefs.density, Math.floor(height * prefs.area / 100 / line))
    const current = new Set(entries.map(item => item.id))
    for (const id of this.seen) if (!current.has(id)) this.seen.delete(id)
    for (const [row, cue] of this.active) {
      if (!prefs.enabled || row >= rows || !current.has(cue.id) || prefs.blocked.includes(cue.memberId)
        || this.position - cue.positionSec >= lifetime) this.active.delete(row)
    }
    for (const cue of entries) {
      if (cue.kind !== 'danmaku' || cue.itemId !== this.itemId || cue.positionSec < this.start ||
        cue.positionSec > this.position || this.seen.has(cue.id)) continue
      this.seen.add(cue.id)
      if (!prefs.enabled || prefs.blocked.includes(cue.memberId) || this.position - cue.positionSec >= lifetime) continue
      // Drop excess cues instead of queuing a burst after a crowded scene.
      for (let row = 0; row < rows; row++) {
        if (this.active.has(row)) continue
        this.active.set(row, cue)
        break
      }
    }
    return Array.from(this.active, ([row, cue]) => ({
      id: cue.id, text: cue.text, top: row * line, progress: (this.position - cue.positionSec) / lifetime,
    }))
  }
}
