import { DanmakuTrack } from '@syncreel/shared/danmaku'
import type { Playback, ToPlayer } from './bridge'

type Overlay = Extract<ToPlayer, { type: 'overlay' }>

// The host page never gets a message bridge or a copy of the room UI.
export function overlay(video: HTMLVideoElement, signal: AbortSignal) {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;pointer-events:none;overflow:hidden;z-index:2147483646'
  const shadow = host.attachShadow({ mode: 'closed' })
  let data: Overlay | undefined
  let track: DanmakuTrack | undefined
  let round = -1
  let frozen: number | undefined
  let frame = 0
  const nodes = new Map<string, HTMLSpanElement>()
  function draw() {
    cancelAnimationFrame(frame)
    if (signal.aborted || !data || !track) return
    const { preferences, cues } = data
    const rect = video.getBoundingClientRect()
    const items = track.frame(cues, frozen ?? video.currentTime, rect.height, preferences)
    for (const [id, node] of nodes) {
      if (!items.some(item => item.id === id)) {
        node.remove()
        nodes.delete(id)
      }
    }
    if (!items.length) return host.remove()
    if (!host.isConnected) document.documentElement.append(host)
    Object.assign(host.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`,
      height: `${rect.height}px`, opacity: String(preferences.opacity / 100) })
    for (const item of items) {
      let node = nodes.get(item.id)
      if (!node) {
        node = document.createElement('span')
        node.style.cssText = 'position:absolute;color:white;white-space:nowrap;text-shadow:0 1px 3px black;font:bold 20px/1.4 sans-serif'
        node.textContent = item.text
        nodes.set(item.id, node)
        shadow.append(node)
      }
      Object.assign(node.style, { top: `${item.top}px`, right: `${item.progress * 100}%`, fontSize: `${preferences.fontSize}px` })
    }
    if (!video.paused) frame = requestAnimationFrame(draw)
  }
  video.addEventListener('timeupdate', draw, { signal })
  window.addEventListener('scroll', draw, { signal, capture: true })
  window.addEventListener('resize', draw, { signal })
  signal.addEventListener('abort', () => { cancelAnimationFrame(frame); host.remove() })
  return {
    update(value: Overlay) { data = value; draw() },
    align(state: Playback) {
      // Paused players may be a fraction of a frame behind the room. A cue
      // sent at that exact pause must still appear before anyone resumes.
      frozen = state.phase === 'playing' ? undefined : state.position
      if (data && round !== state.round) {
        round = state.round
        track = new DanmakuTrack(data.itemId, state.start)
      }
      draw()
    },
  }
}
