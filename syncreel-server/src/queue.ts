import type { QueueAction } from '@syncreel/shared/protocol'
import { selectMedia, type Queue, type Snapshot } from '@syncreel/shared/timeline'

export function selectItem(state: Snapshot, queue: Queue, itemId: string | null, now: number, autoplay = false): Snapshot {
  const item = queue.items.find(i => i.itemId === itemId)
  const next = selectMedia(item?.url ?? '', now, state)
  return { ...next, itemId, queue, rate: state.rate, intent: autoplay ? 'play' : 'pause' }
}

// Resolve IDs against the checked revision. Moving onto a row takes its final index.
export function edit(state: Snapshot, action: QueueAction, actor: string, host: boolean, now: number):
  Snapshot | 'FORBIDDEN' | 'CONFLICT' | 'QUEUE_FULL' {
  const previous = state.queue!
  const items = [...previous.items]
  const queue = { ...previous, items, queueRevision: previous.queueRevision + 1 }
  const current = items.findIndex(i => i.itemId === state.itemId)
  const index = 'itemId' in action ? items.findIndex(i => i.itemId === action.itemId) : -1
  if ('itemId' in action && index < 0) return 'CONFLICT'
  if (!host && action.type !== 'ADD' && !(action.type === 'REMOVE' && index !== current &&
    items[index].addedBy === actor)) return 'FORBIDDEN'

  switch (action.type) {
    case 'REPLACE':
    case 'ADD': {
      const item = { itemId: crypto.randomUUID(), url: action.url, addedBy: actor }
      if (action.type === 'REPLACE' && current >= 0) items[current] = item
      else items.push(item)
      if (items.length > 50 || Buffer.byteLength(JSON.stringify(items)) > 48 * 1024) return 'QUEUE_FULL'
      if (action.type === 'REPLACE') return selectItem(state, queue, item.itemId, now)
      break
    }
    case 'REMOVE':
      if (index === current && !action.confirmCurrent) return 'FORBIDDEN'
      items.splice(index, 1)
      if (index === current) return selectItem(state, queue, items[index]?.itemId ?? null, now)
      break
    case 'CLEAR':
      return selectItem(state, { ...queue, items: [] }, null, now)
    case 'MOVE': {
      const target = items.findIndex(i => i.itemId === action.targetId)
      if (target < 0) return 'CONFLICT'
      items.splice(target, 0, ...items.splice(index, 1))
      break
    }
    case 'SELECT':
      return selectItem(state, queue, action.itemId, now)
    case 'AUTOPLAY':
      queue.autoplay = action.enabled
  }
  return { ...state, queue, revision: state.revision + 1 }
}
