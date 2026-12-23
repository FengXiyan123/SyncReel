import { useEffect, useRef, useState } from 'react'
import {
  ArrowsOutIcon, PauseIcon, PlayIcon, SpeakerHighIcon, SpeakerSlashIcon,
} from '@phosphor-icons/react'
import type { Session } from '@syncreel/shared/client'
import { rates, youtubeId, type Snapshot } from '@syncreel/shared/timeline'
import type { Controls } from '@syncreel/shared/protocol'
import type { Preferences } from '@syncreel/shared/danmaku'
import { Danmaku } from './Danmaku'
import { loadingFailed, unsupported, type Adapter, type TrackMenu } from './adapter'
import { native } from './native'
import { youtube } from './youtube'
import { time } from './time'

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

type Props = {
  session: Session
  state: Snapshot
  localSource?: string
  canControl: boolean
  offline: boolean
  retry: () => void
  preferences: Preferences
}

export function Player({ session, state, localSource, canControl, offline, retry, preferences }: Props) {
  const ref = useRef<HTMLVideoElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const adapter = useRef<Adapter | null>(null)
  const source = localSource ?? state.url
  const embed = youtubeId(source)
  const [menus, setMenus] = useState<TrackMenu[]>([])
  const [controls, setControls] = useState<Controls>({ seek: false, rates: [...rates] })
  const shared = session.getView().welcome?.roster.controls
  const options = controls.rates.filter(rate => !shared || shared.rates.includes(rate))
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)
  const seekable = controls.seek && shared?.seek !== false
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const [waiting, setWaiting] = useState(true)
  const [failure, setFailure] = useState('')
  const [blocked, setBlocked] = useState(false)
  const playing = state.phase === 'playing' && !offline
  const mismatch = state.duration > 0 && duration > 0 && Math.abs(state.duration - duration) > 0.5
  // A personal link must never establish the room duration or force a rate change.
  const sourceIssue = mismatch ? '影片时长与房间不一致，请核对片源。'
    : !localSource || !duration ? ''
    : !state.duration ? '等待房间片源就绪后核对时长…'
    : !controls.seek ? '本机片源暂不支持定位，请换用可跳转的片源。'
    : !controls.rates.includes(state.rate) ? '本机片源不支持房间当前倍速，请更换片源。' : ''
  const pending = state.phase === 'loading' || !duration || !!sourceIssue
  const locked = !canControl || pending || !!failure
  const pauseButton = playing || state.phase === 'waiting'

  useEffect(() => {
    const player = embed ? youtube(container.current!, embed) : native(ref.current!, source)
    adapter.current = player
    let ready = false
    let active = true
    const unsubscribe = player.subscribe((event, error) => {
      if (event === 'error') return setFailure(error ?? loadingFailed)
      if (event === 'blocked') return setBlocked(true)
      if (event === 'waiting') return setWaiting(true)
      if (event === 'canplay') return setWaiting(false)
      if (event === 'playing') { setWaiting(false); setBlocked(false); return }
      if (event === 'ended') return session.ended(state.mediaId)
      if (event === 'ready') {
        const { duration } = player.inspect()
        ready = true
        setDuration(duration)
        setWaiting(false)
        if (session.solo) session.ready(state.mediaId, duration)
      }
      if (!ready) return
      if (event === 'tracks' || event === 'ready') setMenus(player.tracks())
      const info = player.inspect()
      setCurrent(info.current)
      setControls(previous => previous.seek === info.seek && previous.rates.join() === info.rates.join()
        ? previous : { seek: info.seek, rates: info.rates })
    })
    void player.load().catch(error => {
      if (active) setFailure(error.message === unsupported || embed ? error.message : loadingFailed)
    })
    return () => {
      active = false
      unsubscribe()
      player.dispose()
      adapter.current = null
    }
  }, [embed, session, state.mediaId, source])

  useEffect(() => {
    if (!waiting || blocked || failure || offline) return
    const timeout = setTimeout(() => {
      setFailure('视频加载超时，请检查网络或更换视频。')
      adapter.current?.pause()
    }, 45000)
    return () => clearTimeout(timeout)
  }, [waiting, blocked, failure, offline])

  // Re-report on a new round or recovered seat even when the video element was reused.
  useEffect(() => {
    if (offline || session.solo) return
    if (blocked || failure || sourceIssue) session.report(state.mediaId, state.round, 'BLOCKED')
    else if (duration) {
      session.ready(state.mediaId, duration, controls)
      if (waiting) session.report(state.mediaId, state.round, 'BUFFERING')
    }
  }, [session, state.mediaId, state.round, duration, waiting, blocked, failure, sourceIssue, offline, controls])

  useEffect(() => {
    if (duration) adapter.current?.volume(volume, muted)
  }, [duration, volume, muted])

  // Media events report local state only. Only the controls below issue intents.
  useEffect(() => {
    const player = adapter.current!
    if (offline || failure || sourceIssue) {
      player.pause()
      return
    }
    if (pending) return
    let cancelled = false
    function align(immediate: boolean) {
      const info = player.inspect()
      if (!immediate && info.busy) return
      const target = Math.min(duration, session.position(state))
      const drift = target - info.current
      if (info.seek && Math.abs(drift) > (immediate ? 0.05 : 0.8)) {
        player.seek(target)
        player.setRate(state.rate)
      } else {
        const correction = !embed && playing && Math.abs(drift) > 0.1 ? Math.sign(drift) * 0.04 : 0
        player.setRate(state.rate * (1 + correction))
      }
    }
    if (!playing) player.pause()
    align(true)
    if (playing && player.inspect().paused && !blocked) {
      player.play().catch(error => {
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
  }, [session, state, duration, pending, playing, blocked, failure, offline, sourceIssue, embed, controls.seek])

  function enter() {
    const player = adapter.current!
    if (controls.seek) player.seek(Math.min(duration, session.position(state)))
    void player.play().then(() => setBlocked(false)).catch(() => {
      if (session.getView().state?.phase === 'playing') setBlocked(true)
    })
  }

  async function fullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await (container.current ?? ref.current)?.closest('.player')?.requestFullscreen()
  }

  const problem = offline ? '已暂停，正在重连…' : failure || sourceIssue ||
    (state.phase === 'waiting' ? '等待成员缓冲…' : waiting || pending ? '正在加载视频…' : '')
  function toggle() {
    if (!locked) session.control({ type: pauseButton ? 'PAUSE' : 'PLAY' })
  }
  return <section className="player" tabIndex={0} aria-label="播放器，空格播放暂停，方向键跳转，M 静音，F 全屏"
    onKeyDown={e => {
      if (e.target !== e.currentTarget || e.altKey || e.metaKey || e.ctrlKey) return
      switch (e.key.toLowerCase()) {
        case ' ': if (!e.repeat) toggle(); break
        case 'arrowleft':
        case 'arrowright':
          if (seekable && !locked) session.control({ type: 'SEEK',
            value: Math.max(0, current + (e.key === 'ArrowLeft' ? -5 : 5)) })
          break
        case 'm': setMuted(!muted); break
        case 'f': void fullscreen().catch(() => undefined); break
        default: return
      }
      e.preventDefault()
    }}>
    <div className="screen">
      {embed ? <div className="embed" ref={container} /> :
        <video ref={ref} playsInline preload="auto" onClick={e => e.currentTarget.closest('section')?.focus()} />}
      {!session.solo && !embed && !pending && !blocked && !failure &&
        <Danmaku key={state.round} state={state} video={ref} entries={session.getView().history.entries}
          preferences={preferences} />}
      {playing && blocked && !failure && !sourceIssue
        ? <button className="primary overlay" onClick={enter}><PlayIcon weight="fill" />进入观影</button>
        : problem && <p role={failure || mismatch ? 'alert' : 'status'} className="overlay">{problem}</p>}
    </div>
    <div className="px-4 pb-2 sm:px-6 sm:pb-4">
      {failure && <button className="example" onClick={retry}>重试加载</button>}
      <SeekBar current={current} duration={duration} disabled={locked || !seekable}
        seek={value => session.control({ type: 'SEEK', value })} />
      <div className="flex flex-wrap items-center gap-2">
        <button className="icon" aria-label={pauseButton ? '暂停' : '播放'} disabled={locked}
          onClick={toggle}>
          {pauseButton ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
        </button>
        <button className="icon" aria-label={muted ? '取消静音' : '静音'} onClick={() => setMuted(!muted)}>
          {muted || volume === 0 ? <SpeakerSlashIcon /> : <SpeakerHighIcon />}
        </button>
        <input type="range" aria-label="音量" className="min-w-0 w-24" min="0" max="1" step="0.01"
          value={muted ? 0 : volume} onChange={event => {
            const level = event.currentTarget.valueAsNumber
            setMuted(false)
            setVolume(level)
          }} />
        <select className="speed ml-auto" aria-label="播放倍速" value={state.rate} disabled={locked || options.length < 2}
          onChange={e => {
            const value = rates.find(rate => rate === Number(e.target.value))
            if (value) session.control({ type: 'RATE', value })
          }}>
          {rates.map(rate => <option key={rate} disabled={!options.includes(rate)} value={rate}>{rate}×</option>)}
        </select>
        {!embed && document.pictureInPictureEnabled && <button className="quiet" disabled={!duration || !!failure}
          onClick={() => {
            const task = document.pictureInPictureElement ? document.exitPictureInPicture() :
              ref.current!.requestPictureInPicture()
            void task.catch(() => undefined)
          }}>画中画</button>}
        {document.fullscreenEnabled && <button className="icon" aria-label="切换全屏"
          onClick={() => void fullscreen().catch(() => undefined)}><ArrowsOutIcon /></button>}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm text-slate-300">
        {menus.map(menu => <label key={menu.label}>{menu.label} <select className="speed" value={menu.selected}
          onChange={e => {
            menu.select(Number(e.target.value))
            setMenus(adapter.current!.tracks())
          }}>{menu.options.map((name, i) => <option key={i} value={i}>{name}</option>)}</select></label>)}
        {!!duration && !seekable && <span>当前设备或成员不支持定位</span>}
        {!!duration && options.length < rates.length && <span>部分倍速受限</span>}
        {embed && <span>通过下方控件同步，站内操作仅影响本机。</span>}
      </div>
    </div>
  </section>
}
