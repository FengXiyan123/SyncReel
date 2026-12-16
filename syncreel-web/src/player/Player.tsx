import { useEffect, useRef, useState } from 'react'
import {
  ArrowsOutIcon, PauseIcon, PlayIcon, SpeakerHighIcon, SpeakerSlashIcon,
} from '@phosphor-icons/react'
import type { Session } from '@syncreel/shared/client'
import { rates, type Snapshot } from '@syncreel/shared/timeline'

function time(value: number) {
  const seconds = Math.floor(value)
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60]
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600))
  return parts.map(n => String(n).padStart(2, '0')).join(':')
}

function SeekBar({ duration, current, seek, disabled }: {
  duration: number; current: number; disabled: boolean; seek: (position: number) => void
}) {
  const [preview, setPreview] = useState<number>()
  const dragging = useRef(false)
  return <div className="flex items-center gap-3 text-xs tabular-nums sm:text-sm">
    <span>{time(preview ?? current)}</span>
    <input aria-label="进度" type="range" min="0" max={duration} step="0.1" disabled={disabled || !duration}
      className="min-w-0 flex-1" value={preview ?? current}
      onPointerDown={event => {
        dragging.current = true
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onChange={event => {
        const value = event.currentTarget.valueAsNumber
        if (dragging.current) setPreview(value)
        else seek(value)
      }}
      onPointerCancel={() => { dragging.current = false; setPreview(undefined) }}
      onPointerUp={event => {
        if (dragging.current) seek(event.currentTarget.valueAsNumber)
        dragging.current = false
        setPreview(undefined)
      }} />
    <span>{time(duration)}</span>
  </div>
}

type Props = { session: Session; state: Snapshot; canControl: boolean; offline: boolean }

export function Player({ session, state, canControl, offline }: Props) {
  const ref = useRef<HTMLVideoElement>(null)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)
  const [seekable, setSeekable] = useState(false)
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const [waiting, setWaiting] = useState(true)
  const [failure, setFailure] = useState('')
  const [blocked, setBlocked] = useState(false)
  const playing = state.phase === 'playing' && !offline
  const mismatch = state.duration > 0 && duration > 0 && Math.abs(state.duration - duration) > 0.5
  const pending = state.phase === 'loading' || !duration || mismatch
  const locked = !canControl || pending || !!failure
  const pauseButton = playing || state.phase === 'waiting'

  function observe(video: HTMLVideoElement) {
    setCurrent(video.currentTime)
    setSeekable(video.seekable.length > 0)
  }

  useEffect(() => {
    const video = ref.current!
    video.src = state.url
    return () => {
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [state.url])

  useEffect(() => {
    if (!waiting || blocked || failure || offline) return
    const timeout = setTimeout(() => {
      setFailure('视频加载超时，请检查网络或更换视频。')
      ref.current?.pause()
    }, 45000)
    return () => clearTimeout(timeout)
  }, [waiting, blocked, failure, offline])

  // Re-report on a new round or recovered seat even when the video element was reused.
  useEffect(() => {
    if (offline || session.solo) return
    if (blocked || failure || mismatch) session.report(state.mediaId, state.round, 'BLOCKED')
    else if (duration) {
      session.ready(state.mediaId, duration)
      if (waiting) session.report(state.mediaId, state.round, 'BUFFERING')
    }
  }, [session, state.mediaId, state.round, duration, waiting, blocked, failure, mismatch, offline])

  // Media events report local state only. Only the controls below issue intents.
  useEffect(() => {
    const video = ref.current!
    if (offline || failure || mismatch) {
      video.pause()
      return
    }
    if (pending) return
    let cancelled = false
    function align(immediate: boolean) {
      if (!immediate && (video.seeking || video.readyState < 3)) return
      const target = Math.min(duration, session.position(state))
      const drift = target - video.currentTime
      if (Math.abs(drift) > (immediate ? 0.05 : 0.8)) {
        video.currentTime = target
        video.playbackRate = state.rate
      } else {
        const correction = playing && Math.abs(drift) > 0.1 ? Math.sign(drift) * 0.04 : 0
        video.playbackRate = state.rate * (1 + correction)
      }
    }
    if (!playing) video.pause()
    align(true)
    if (playing && video.paused && !blocked) {
      video.play().catch(error => {
        if (cancelled || error.name === 'AbortError') return
        if (error.name === 'NotAllowedError') setBlocked(true)
        else setFailure('播放失败，请检查视频格式或更换视频。')
      })
    }
    const timer = playing && !blocked ? setInterval(() => align(false), 2000) : undefined
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [session, state, duration, pending, playing, blocked, failure, offline, mismatch])

  function enter() {
    const video = ref.current!
    video.currentTime = Math.min(duration, session.position(state))
    void video.play().then(() => setBlocked(false)).catch(() => {
      if (session.getView().state?.phase === 'playing') setBlocked(true)
    })
  }

  async function fullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await ref.current?.closest('.player')?.requestFullscreen()
  }

  const problem = offline ? '已暂停，正在重连…' : failure || (mismatch ? '影片时长与房间不一致，请核对片源。'
    : state.phase === 'waiting' ? '等待成员缓冲…' : waiting || pending ? '正在加载视频…' : '')
  return <section className="player">
    <div className="screen">
      <video ref={ref} playsInline preload="auto"
        onLoadedMetadata={e => {
          const video = e.currentTarget
          if (!Number.isFinite(video.duration) || video.duration <= 0) {
            setFailure('仅支持有固定时长的点播视频，请更换视频。')
            return
          }
          setDuration(video.duration)
          observe(video)
          if (session.solo) session.ready(state.mediaId, video.duration)
        }}
        onTimeUpdate={e => observe(e.currentTarget)}
        onProgress={e => observe(e.currentTarget)}
        onWaiting={() => setWaiting(true)}
        onCanPlay={() => setWaiting(false)}
        onPlaying={() => setWaiting(false)}
        onEnded={() => session.ended(state.mediaId)}
        onError={event => {
          if (event.currentTarget.error?.code === MediaError.MEDIA_ERR_DECODE) {
            setFailure('视频解码失败，请更换为浏览器支持的 H.264 / AAC 视频。')
          } else {
            setFailure(session.host
              ? '无法播放，请更换为可访问的 MP4 视频直链。' : '无法加载视频，请检查网络或联系房主更换视频。')
          }
        }}
      />
      {playing && blocked && !failure
        ? <button className="primary overlay" onClick={enter}><PlayIcon weight="fill" />进入观影</button>
        : problem && <p role={failure ? 'alert' : 'status'} className="overlay">{problem}</p>}
    </div>
    <div className="px-4 pb-2 sm:px-6 sm:pb-4">
      <SeekBar current={current} duration={duration} disabled={locked || !seekable}
        seek={value => session.control({ type: 'SEEK', value })} />
      <div className="flex items-center gap-2">
        <button className="icon" aria-label={pauseButton ? '暂停' : '播放'} disabled={locked}
          onClick={() => session.control({ type: pauseButton ? 'PAUSE' : 'PLAY' })}>
          {pauseButton ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
        </button>
        <button className="icon" aria-label={muted ? '取消静音' : '静音'} onClick={() => {
          ref.current!.muted = !muted
          setMuted(!muted)
        }}>
          {muted || volume === 0 ? <SpeakerSlashIcon /> : <SpeakerHighIcon />}
        </button>
        <input type="range" aria-label="音量" className="min-w-0 w-24" min="0" max="1" step="0.01"
          value={muted ? 0 : volume} onChange={event => {
            const level = event.currentTarget.valueAsNumber
            ref.current!.volume = level
            ref.current!.muted = false
            setMuted(false)
            setVolume(level)
          }} />
        <select className="speed ml-auto" aria-label="播放倍速" value={state.rate} disabled={locked}
          onChange={e => {
            const value = rates.find(rate => rate === Number(e.target.value))
            if (value) session.control({ type: 'RATE', value })
          }}>
          {rates.map(rate => <option key={rate} value={rate}>{rate}×</option>)}
        </select>
        {document.fullscreenEnabled && <button className="icon" aria-label="切换全屏"
          onClick={() => void fullscreen().catch(() => undefined)}><ArrowsOutIcon /></button>}
      </div>
    </div>
  </section>
}
