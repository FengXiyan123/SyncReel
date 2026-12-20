import { Room, type Peer } from './room.ts'
import type { Checkpoint, Store } from './store.ts'

// Only one writer per room. Other rooms do not wait on its database work.
export class Channel {
  private room: Room
  private store?: Store
  private drop: () => void
  private now: () => number
  private lastSave: number
  private pending = 0
  private tail = Promise.resolve()
  private effects?: (() => void)[]
  private deleting = false
  private closed = false

  constructor(url: string, now: () => number, drop: () => void, store?: Store, saved?: Checkpoint) {
    this.now = now
    this.store = store
    this.drop = drop
    this.room = new Room(url, now(), () => { this.deleting = true }, saved)
    this.lastSave = saved ? now() : -Infinity
  }

  get id() { return this.room.id }

  emit(effect: () => void) {
    if (this.effects) this.effects.push(effect)
    else effect()
  }

  tick() {
    if (!this.pending) this.run((room, time) => room.tick(time))
  }

  run(work: (room: Room, time: number) => void, peer?: Peer, entering = false, retryLeave = false) {
    if (peer && this.pending >= 80) return peer.reject('LIMIT', true)
    this.pending++
    this.tail = this.tail.then(async () => {
      if (this.closed) return peer?.reject('EXPIRED', true)
      const time = this.now()
      const draft = this.store ? this.room.fork() : this.room
      const effects: (() => void)[] = []
      this.effects = effects
      this.deleting = false
      try { work(draft, time) } finally { this.effects = undefined }
      if (this.store) {
        if (this.deleting) await this.store.remove(this.id)
        else if (draft.differsFrom(this.room) || time - this.lastSave >= 15_000) {
          await this.store.save(draft.checkpoint(time))
          this.lastSave = time
        }
      }
      this.room = draft
      if (this.deleting) {
        this.closed = true
        this.drop()
      }
      for (const send of effects) send()
    }).catch(() => {
      if (this.lastSave === -Infinity) {
        this.closed = true
        this.drop()
      }
      peer?.reject('STORAGE', entering)
      // A closed socket cannot retry LEAVE. Reconcile it once storage recovers.
      if (retryLeave && !this.closed) setTimeout(() => this.run(work, undefined, false, true), 5000).unref()
    }).finally(() => { this.pending-- })
  }
}
