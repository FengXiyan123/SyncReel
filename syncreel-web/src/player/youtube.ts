/// <reference types="youtube" />
import { rates } from '@syncreel/shared/timeline'
import { live, type Adapter, type Listener } from './adapter'

let loading: Promise<void> | undefined
function loadApi() {
  if (typeof YT !== 'undefined' && YT.Player) return Promise.resolve()
  return loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    const api = window as Window & { onYouTubeIframeAPIReady?: () => void }
    const timeout = window.setTimeout(fail, 12000)
    function fail() {
      clearTimeout(timeout)
      delete api.onYouTubeIframeAPIReady
      script.remove()
      loading = undefined
      reject(new Error('YouTube 播放器加载失败，请检查网络或改用其他片源。'))
    }
    api.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout)
      delete api.onYouTubeIframeAPIReady
      resolve()
    }
    script.onerror = fail
    document.head.append(script)
  })
}

export function youtube(container: HTMLElement, id: string): Adapter {
  let listener: Listener | undefined
  let player: YT.Player | undefined
  let timer: number | undefined
  let disposed = false
  let ready = false
  function observe() {
    if (disposed || !player) return
    const data = player.getVideoData() as YT.VideoData & { isLive?: boolean }
    if (data.isLive || (data.video_id && data.video_id !== id)) {
      clearInterval(timer)
      listener?.('error', data.isLive ? live : '嵌入内容已改变，已停止跟随。')
      return
    }
    if (data.video_id !== id || !(player.getDuration() > 0)) return
    listener?.(ready ? 'progress' : 'ready')
    ready = true
  }
  return {
    subscribe(fn) { listener = fn; return () => { listener = undefined } },
    async load() {
      await loadApi()
      if (disposed) return
      const frame = document.createElement('iframe')
      frame.title = 'YouTube 视频'
      frame.allow = 'autoplay; fullscreen; picture-in-picture'
      frame.referrerPolicy = 'origin'
      const params = new URLSearchParams({ enablejsapi: '1', playsinline: '1', origin: location.origin })
      frame.src = `https://www.youtube.com/embed/${id}?${params}`
      container.replaceChildren(frame)
      player = new YT.Player(frame, { events: {
        onReady() {
          if (disposed) return
          timer = window.setInterval(observe, 350)
          observe()
        },
        onStateChange({ data }) {
          if (data === YT.PlayerState.BUFFERING) listener?.('waiting')
          if (data === YT.PlayerState.PLAYING) listener?.('playing')
          if (data === YT.PlayerState.PAUSED) listener?.('canplay')
          if (data === YT.PlayerState.ENDED) listener?.('ended')
        },
        onAutoplayBlocked: () => listener?.('blocked'),
        onError({ data }) {
          const errors: Record<number, string> = {
            2: '视频 ID 无效。', 5: '当前浏览器无法播放此嵌入视频。', 100: '视频已移除或为私享内容。',
            101: '发布者不允许嵌入播放。', 150: '发布者不允许嵌入播放。', 153: '嵌入来源验证失败，请检查站点来源策略。',
          }
          listener?.('error', errors[data] ?? 'YouTube 播放失败，请核对访问限制。')
        },
      } })
    },
    inspect() {
      const state = player!.getPlayerState()
      const options = player!.getAvailablePlaybackRates()
      return { duration: player!.getDuration(), current: player!.getCurrentTime(), seek: true,
        rates: rates.filter(rate => rate === 1 || options.includes(rate)),
        paused: state !== YT.PlayerState.PLAYING, busy: state === YT.PlayerState.BUFFERING }
    },
    async play() { player?.playVideo() },
    pause() { if (ready) player?.pauseVideo() },
    seek(value) { player?.seekTo(value, true) },
    setRate(value) {
      if (player?.getPlaybackRate() !== value && player?.getAvailablePlaybackRates().includes(value)) {
        player.setPlaybackRate(value)
      }
    },
    volume(level, muted) {
      player?.setVolume(Math.round(level * 100))
      if (muted) player?.mute()
      else player?.unMute()
    },
    tracks: () => [],
    dispose() {
      disposed = true
      clearInterval(timer)
      player?.destroy()
      container.replaceChildren()
    },
  }
}
