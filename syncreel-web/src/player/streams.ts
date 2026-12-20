import { httpError, live, loadingFailed, protectedMedia, unsupported, type Listener, type TrackMenu } from './adapter'

export type Stream = { dispose(): void; tracks(): TrackMenu[] }

export async function attach(kind: 'hls' | 'dash', video: HTMLVideoElement, url: string,
  signal: AbortSignal, emit: Listener): Promise<Stream | undefined> {
  if (kind === 'hls') {
    const { default: Hls } = await import('hls.js')
    if (signal.aborted) return
    if (!Hls.isSupported()) throw new Error(unsupported)
    const hls = new Hls({ enableWorker: true })
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (data.fatal) emit('error', httpError(data.response?.code) ??
        (data.type === Hls.ErrorTypes.MEDIA_ERROR ? unsupported : loadingFailed))
    })
    hls.on(Hls.Events.LEVEL_LOADED, (_, { details }) => {
      if (details.live) emit('error', live)
    })
    hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => emit('tracks'))
    hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, () => emit('tracks'))
    hls.on(Hls.Events.LEVEL_SWITCHED, () => emit('tracks'))
    hls.attachMedia(video)
    hls.loadSource(url)
    return {
      dispose: () => hls.destroy(),
      tracks() {
        const menus: TrackMenu[] = []
        if (hls.levels.length) menus.push({ label: '清晰度',
          options: ['自动', ...hls.levels.map(l => l.height ? `${l.height}p` : `${Math.round(l.bitrate / 1000)} kbps`)],
          selected: hls.autoLevelEnabled ? 0 : hls.currentLevel + 1,
          select: i => { hls.currentLevel = i - 1 } })
        if (hls.audioTracks.length) menus.push({ label: '音轨', options: hls.audioTracks.map(t => t.name),
          selected: hls.audioTrack, select: i => { hls.audioTrack = i } })
        if (hls.subtitleTracks.length) menus.push({ label: '字幕',
          options: ['关闭', ...hls.subtitleTracks.map(t => t.name)], selected: hls.subtitleTrack + 1,
          select: i => { hls.subtitleTrack = i - 1 } })
        return menus
      },
    }
  }

  const { MediaPlayer } = await import('dashjs')
  if (signal.aborted) return
  if (!window.MediaSource) throw new Error(unsupported)
  const player = MediaPlayer().create()
  let quality = 0
  player.updateSettings({ debug: { logLevel: 0 } })
  player.on(MediaPlayer.events.ERROR, () => emit('error', loadingFailed))
  player.on(MediaPlayer.events.STREAM_INITIALIZED, () => {
    if (player.isDynamic()) emit('error', live)
    else if (player.getTracksFor('video').some(t => t.contentProtection?.length)) emit('error', protectedMedia)
  })
  player.initialize(video, url, false)
  return {
    dispose: () => player.destroy(),
    tracks() {
      const menus: TrackMenu[] = []
      const levels = player.getRepresentationsByType('video')
      if (levels.length) menus.push({ label: '清晰度', selected: quality,
        options: ['自动', ...levels.map(l => `${l.height}p`)],
        select: i => {
          player.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: i === 0 } } } })
          quality = i
          if (i) player.setRepresentationForTypeById('video', levels[i - 1].id, true)
        } })
      const audio = player.getTracksFor('audio')
      if (audio.length) menus.push({ label: '音轨', options: audio.map((t, i) => t.lang || `音轨 ${i + 1}`),
        selected: audio.findIndex(t => t.id === player.getCurrentTrackFor('audio')?.id),
        select: i => player.setCurrentTrack(audio[i]) })
      const text = player.getTracksFor('text')
      if (text.length) menus.push({ label: '字幕', options: ['关闭', ...text.map((t, i) => t.lang || `字幕 ${i + 1}`)],
        selected: player.getCurrentTextTrackIndex() + 1, select: i => player.setTextTrack(i - 1) })
      return menus
    },
  }
}
