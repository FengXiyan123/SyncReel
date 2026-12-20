import type { Controls } from '@syncreel/shared/protocol'

export type TrackMenu = {
  label: '音轨' | '字幕' | '清晰度'
  options: string[]
  selected: number
  select: (index: number) => void
}
export type Inspection = Controls & {
  duration: number
  current: number
  paused: boolean
  busy: boolean
}
export type MediaEvent = 'ready' | 'progress' | 'waiting' | 'canplay' | 'playing' | 'blocked' | 'ended' | 'tracks' | 'error'
export type Listener = (event: MediaEvent, error?: string) => void
export interface Adapter {
  load(): Promise<void>
  inspect(): Inspection
  subscribe(listener: Listener): () => void
  play(): Promise<void>
  pause(): void
  seek(value: number): void
  setRate(rate: number): void
  volume(level: number, muted: boolean): void
  tracks(): TrackMenu[]
  dispose(): void
}

export const live = '直播或无固定时长的内容不支持同步，请更换点播视频。'
export const protectedMedia = '该视频受保护，请在有访问权限的原站观看。'
export const unsupported = '当前浏览器不支持这种媒体格式或编码，请换用其他片源。'
export const loadingFailed = '无法播放，媒体加载失败。请检查片源、网络及跨域设置。'

export function httpError(status?: number) {
  if (status === 401 || status === 403) return '无法播放，视频源拒绝访问，请确认权限。'
  if (status === 404 || status === 410) return '无法播放，视频地址已失效或不存在。'
  if (status && status >= 500) return '无法播放，视频服务暂不可用。'
}

// Inspect a bounded manifest only. If CORS hides it, let the native player try.
async function manifestProblem(url: string, signal: AbortSignal, kind: 'hls' | 'dash') {
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) }).catch(() => undefined)
  if (!response?.body) return
  const reader = response.body.getReader()
  try {
    if (!response.ok) return httpError(response.status)
    const decoder = new TextDecoder()
    let text = ''
    while (text.length <= 256 * 1024) {
      const { done, value } = await reader.read()
      if (done) {
        if (kind === 'hls') {
          if (text.includes('#EXTINF:') && !text.includes('#EXT-X-ENDLIST')) return live
          if (/^#EXT-X-(SESSION-)?KEY:.*KEYFORMAT="(?!identity")/m.test(text)) return protectedMedia
        } else {
          if (/<MPD\b[^>]*\btype\s*=\s*["']dynamic["']/i.test(text)) return live
          if (/<(?:\w+:)?ContentProtection\b/i.test(text)) return protectedMedia
        }
        return
      }
      text += decoder.decode(value, { stream: true })
    }
  } catch {
    // An interrupted probe is not evidence of a format or permissions error.
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export async function probe(url: string, signal: AbortSignal, video: HTMLVideoElement) {
  // Cross-origin native playback often works even when a HEAD probe is disallowed.
  const response = await fetch(url, { method: 'HEAD', credentials: 'omit', referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]) }).catch(() => undefined)
  const mime = response?.ok ? response.headers.get('content-type')?.toLowerCase() ?? '' : ''
  const path = new URL(url).pathname.toLowerCase()
  const kind: 'hls' | 'dash' | 'native' = mime.includes('mpegurl') ? 'hls' : mime.includes('dash+xml') ? 'dash' :
    mime.startsWith('video/') ? 'native' : path.endsWith('.m3u8') ? 'hls' : path.endsWith('.mpd') ? 'dash' : 'native'
  const codecMissing = mime.includes('codecs=') && !video.canPlayType(mime)
  const failure = mime.includes('text/html') ? '这是网页地址，请使用视频直链或支持的 YouTube 链接。' :
    httpError(response?.status) ?? (codecMissing ? unsupported : loadingFailed)
  const problem = kind === 'native' ? undefined : await manifestProblem(url, signal, kind)
  return { kind, failure, problem }
}
