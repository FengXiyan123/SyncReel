import { useEffect, useMemo, useRef, useState } from 'react'
import { DanmakuTrack, type Preferences } from '@syncreel/shared/danmaku'
import type { Entry } from '@syncreel/shared/messages'
import type { Snapshot } from '@syncreel/shared/timeline'

type Props = {
  state: Snapshot
  video: React.RefObject<HTMLVideoElement | null>
  entries: Entry[]
  preferences: Preferences
}

export function Danmaku({ state, video, entries, preferences }: Props) {
  const layer = useRef<HTMLDivElement>(null)
  const [track] = useState(() => new DanmakuTrack(state.itemId!, state.positionSec))
  const cues = useMemo(() => entries.filter(m => m.kind === 'danmaku' && m.itemId === state.itemId),
    [entries, state.itemId])
  const [visible, setVisible] = useState<ReturnType<DanmakuTrack['frame']>>([])

  useEffect(() => {
    const screen = layer.current!
    const player = video.current!
    let request = 0
    let height = screen.clientHeight
    let last = -1
    function draw() {
      const time = state.phase === 'playing' ? player.currentTime : state.positionSec
      if (!player.seeking && time !== last) {
        last = time
        const next = track.frame(cues, time, height, preferences)
        setVisible(old => next.length || old.length ? next : old)
        if (!next.length) return
      }
      if (state.phase === 'playing' && cues.length && preferences.enabled) request = requestAnimationFrame(draw)
    }
    const resize = new ResizeObserver(() => {
      height = screen.clientHeight
      last = -1
      cancelAnimationFrame(request)
      draw()
    })
    resize.observe(screen)
    function refresh() {
      cancelAnimationFrame(request)
      draw()
    }
    player.addEventListener('seeked', refresh)
    player.addEventListener('timeupdate', refresh)
    // Player alignment runs in an effect after a new round mounts.
    request = requestAnimationFrame(draw)
    return () => {
      player.removeEventListener('seeked', refresh)
      player.removeEventListener('timeupdate', refresh)
      cancelAnimationFrame(request)
      resize.disconnect()
    }
  }, [track, state, cues, preferences, video])

  return <div ref={layer} className="danmaku" aria-hidden="true"
    style={{ fontSize: preferences.fontSize, opacity: preferences.opacity / 100 }}>
    {visible.map(({ id, text, top, progress }) => <span key={id} style={{
      top, right: `${progress * 100}%`,
    }}>{text}</span>)}
  </div>
}
