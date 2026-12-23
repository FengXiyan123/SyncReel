import { alignment, rates, type Action } from '@syncreel/shared/timeline'
import { overlay } from './overlay'
import type { FromPlayer, Playback, ToPlayer } from './bridge'

type Send = (message: FromPlayer) => void

function bind(video: HTMLVideoElement, send: Send, signal: AbortSignal) {
  const source = video.currentSrc
  const display = overlay(video, signal)
  let round = -1
  let gesture = -Infinity
  let blocked = false
  let offline = false
  const expected = new Map<Action['type'], { value: number; until: number }>()
  function mark(type: Action['type'], value = 0) {
    expected.set(type, { value, until: performance.now() + 1500 })
  }
  function changed() {
    if (video.isConnected && source === video.currentSrc && !video.srcObject && !video.mediaKeys) return false
    send({ type: 'unavailable', reason: 'changed' })
    return true
  }
  function ready() {
    if (changed() || offline || video.readyState < 2) return
    send({ type: 'ready', duration: video.duration, seek: video.seekable.length > 0 })
  }
  function intent(action: Action) {
    const match = expected.get(action.type)
    expected.delete(action.type)
    const now = performance.now()
    if (match && now <= match.until &&
      (!('value' in action) || Math.abs(action.value - match.value) < (action.type === 'SEEK' ? 0.5 : 0.001))) return
    if (!offline && !blocked && now - gesture < 1800 && !changed()) send({ type: 'intent', action, round })
  }
  // Direct interactions with native controls are retargeted to their video
  // element. Site scripts, browser auto-pauses and other videos aren't intents.
  for (const name of ['pointerdown', 'pointerup', 'keydown', 'click']) {
    video.addEventListener(name, event => {
      if (event.isTrusted) gesture = performance.now()
    }, { capture: true, signal })
  }
  video.addEventListener('play', () => {
    if (blocked) { blocked = false; ready() }
    else intent({ type: 'PLAY' })
  }, { signal })
  video.addEventListener('pause', () => {
    if (!video.ended && !video.seeking) intent({ type: 'PAUSE' })
  }, { signal })
  video.addEventListener('seeked', () => intent({ type: 'SEEK', value: video.currentTime }), { signal })
  video.addEventListener('ratechange', () => {
    const value = rates.find(rate => rate === video.playbackRate)
    if (value) intent({ type: 'RATE', value })
  }, { signal })
  video.addEventListener('waiting', () => { if (!blocked && !video.seeking) send({ type: 'waiting', round }) }, { signal })
  video.addEventListener('ended', () => send({ type: 'ended', round }), { signal })
  for (const name of ['playing', 'canplay', 'durationchange']) video.addEventListener(name, ready, { signal })
  for (const name of ['emptied', 'encrypted', 'error']) {
    video.addEventListener(name, () => send({ type: 'unavailable', reason: 'failed' }), { signal })
  }
  function rate(value: number) {
    if (video.playbackRate === value) return
    mark('RATE', value)
    video.playbackRate = value
  }
  const originalRate = video.playbackRate
  signal.addEventListener('abort', () => {
    if (source === video.currentSrc && video.playbackRate !== originalRate) video.playbackRate = originalRate
  })
  function align(state: Playback) {
    if (changed()) return
    const next = round !== state.round || offline !== state.offline
    round = state.round
    offline = state.offline
    if (next || state.immediate) {
      gesture = -Infinity
      if (!blocked) ready()
    }
    if (state.phase === 'loading' && !offline) return
    const playing = !offline && state.phase === 'playing'
    if (!playing && !video.paused) {
      mark('PAUSE')
      video.pause()
    }
    if (offline || (!state.immediate && (video.seeking || video.readyState < 3))) return
    const correction = alignment(state.position - video.currentTime, state.rate, state.immediate, !!video.seekable.length, playing)
    if (correction.seek) {
      mark('SEEK', state.position)
      video.currentTime = state.position
    }
    rate(correction.rate)
    display.align(state)
    if (playing && video.paused && !blocked) {
      mark('PLAY')
      void video.play().catch(error => {
        if (signal.aborted || round !== state.round || error.name === 'AbortError') return
        blocked = true
        send({ type: 'blocked', round })
      })
    }
  }
  return { align, update: display.update }
}

function accept(port: chrome.runtime.Port) {
  if (port.name !== 'player' || port.sender?.id !== chrome.runtime.id) return
  chrome.runtime.onConnect.removeListener(accept)
  const abort = new AbortController()
  const send: Send = message => { if (!abort.signal.aborted) port.postMessage(message) }
  let candidates: { video: HTMLVideoElement; source: string }[] = []
  let target: ReturnType<typeof bind> | undefined
  port.onDisconnect.addListener(() => abort.abort())
  window.addEventListener('pagehide', () => { abort.abort(); port.disconnect() }, { signal: abort.signal })
  port.onMessage.addListener((message: ToPlayer) => {
    if (abort.signal.aborted) return
    if (message.type === 'scan') {
      if (document.querySelector('[data-syncreel-player]')) return send({ type: 'unavailable', reason: 'web' })
      candidates = Array.from(document.querySelectorAll('video'))
        .filter(v => v.currentSrc && !v.mediaKeys && !v.srcObject && Number.isFinite(v.duration) && v.duration > 0)
        .slice(0, 32).map(video => ({ video, source: video.currentSrc }))
      send({ type: 'list', candidates: candidates.map(({ video, source }, index) => ({
        index, duration: video.duration, width: video.videoWidth, height: video.videoHeight, exact: source === message.url,
      })) })
    } else if (message.type === 'bind') {
      const entry = candidates[message.index]
      if (!entry || !entry.video.isConnected || entry.source !== entry.video.currentSrc) {
        return send({ type: 'unavailable', reason: 'changed' })
      }
      target = bind(entry.video, send, abort.signal)
      candidates = []
    } else if (message.type === 'overlay') target?.update(message)
    else target?.align(message)
  })
}

chrome.runtime.onConnect.addListener(accept)
setTimeout(() => chrome.runtime.onConnect.removeListener(accept), 5000)
