import { rates } from '@syncreel/shared/timeline'
import { live, loadingFailed, probe, protectedMedia, unsupported, type Adapter, type Listener, type TrackMenu } from './adapter'
import { attach, type Stream } from './streams'

type AudioTrack = { enabled: boolean; label: string; language: string }

function tracks(video: HTMLVideoElement) {
  const menus: TrackMenu[] = []
  const audio = Array.from((video as HTMLVideoElement & { audioTracks?: ArrayLike<AudioTrack> }).audioTracks ?? [])
  if (audio.length) menus.push({ label: '音轨', selected: audio.findIndex(t => t.enabled),
    options: audio.map((t, i) => t.label || t.language || `音轨 ${i + 1}`),
    select: i => audio.forEach((t, j) => { t.enabled = j === i }) })
  const text = Array.from(video.textTracks).filter(t => ['subtitles', 'captions'].includes(t.kind))
  if (text.length) menus.push({ label: '字幕', selected: text.findIndex(t => t.mode === 'showing') + 1,
    options: ['关闭', ...text.map((t, i) => t.label || t.language || `字幕 ${i + 1}`)],
    select: i => text.forEach((t, j) => { t.mode = j + 1 === i ? 'showing' : 'disabled' }) })
  return menus
}

export function native(video: HTMLVideoElement, url: string): Adapter {
  const cancel = new AbortController()
  const { signal } = cancel
  let stream: Stream | undefined
  let listener: Listener | undefined
  let failure = loadingFailed
  let failed = false
  const emit: Listener = (event, error) => {
    if (signal.aborted || failed) return
    if (event === 'error') failed = true
    listener?.(event, error)
  }
  const on = (event: keyof HTMLMediaElementEventMap, fn: () => void) => video.addEventListener(event, fn, { signal })

  return {
    subscribe(fn) { listener = fn; return () => { listener = undefined } },
    async load() {
      const result = await probe(url, signal, video)
      if (signal.aborted) return
      if (result.problem) return emit('error', result.problem)
      failure = result.failure
      on('error', () => {
        const code = video.error?.code
        emit('error', code === MediaError.MEDIA_ERR_DECODE ? '视频解码失败，请更换编码或浏览器。' :
          code === MediaError.MEDIA_ERR_NETWORK ? '网络中断，请检查网络后重试。' : failure)
      })
      video.addEventListener('encrypted', () => emit('error', protectedMedia), { signal })
      on('loadeddata', () => {
        if (!Number.isFinite(video.duration) || video.duration <= 0) return emit('error', live)
        if (!video.videoWidth || !video.videoHeight) return emit('error', unsupported)
        emit('ready')
      })
      on('timeupdate', () => emit('progress'))
      on('progress', () => emit('progress'))
      on('canplay', () => emit('canplay'))
      on('playing', () => emit('playing'))
      on('waiting', () => emit('waiting'))
      on('ended', () => emit('ended'))
      video.textTracks.addEventListener('addtrack', () => emit('tracks'), { signal })
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl')
      if (result.kind === 'native' || (result.kind === 'hls' && nativeHls)) video.src = url
      else {
        stream = await attach(result.kind, video, url, signal, emit)
        if (signal.aborted) stream?.dispose()
      }
    },
    inspect() {
      const range = video.seekable
      return { duration: video.duration, current: video.currentTime, paused: video.paused,
        seek: range.length > 0 && range.end(range.length - 1) > range.start(0),
        rates: [...rates], busy: video.seeking || video.readyState < 3 }
    },
    play: () => video.play(),
    pause: () => video.pause(),
    seek: value => { video.currentTime = value },
    setRate: rate => { video.playbackRate = rate },
    volume(level, muted) { video.muted = muted; video.volume = level },
    tracks: () => stream ? stream.tracks() : tracks(video),
    dispose() {
      cancel.abort()
      stream?.dispose()
      video.pause()
      video.removeAttribute('src')
      video.load()
    },
  }
}
