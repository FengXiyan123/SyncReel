import { Session } from '@syncreel/shared/client'
import { defaults } from '@syncreel/shared/danmaku'
import type { History } from '@syncreel/shared/messages'
import { clientMessage, endpoint, version, type Hello } from '@syncreel/shared/protocol'
import { action, rates } from '@syncreel/shared/timeline'
import { permission, type Command, type FromPlayer, type PanelState, type ToPlayer } from './bridge'

const hello = { version, client: 'extension', capabilities: ['play', 'seek', 'rate'] } satisfies Omit<Hello, 'type'>
const panelUrl = chrome.runtime.getURL('index.html')
const panels = new Set<chrome.runtime.Port>()
const initial = (): PanelState => ({ preferences: defaults, candidates: [], hint: '', position: 0, scan: 0 })
let panel = initial()
let room: Session | undefined
let selected: number | undefined
let player: chrome.runtime.Port | undefined
let generation = 0
let previousKey = ''
let lastRound = 0
let lastMedia = ''
let lastHistory: History | undefined
let lastStatus = ''
let timer: ReturnType<typeof setInterval> | undefined

function publish() {
  const view = room?.getView()
  panel.position = view?.state && room ? room.position(view.state) : 0
  panel.view = view?.welcome ? { ...view, welcome: { ...view.welcome, resumeKey: '' } } : view
  for (const port of panels) port.postMessage(panel)
}

function send(message: ToPlayer) {
  player?.postMessage(message)
}

function release(hint = '') {
  ++panel.scan
  player?.disconnect()
  player = undefined
  panel.candidates = []
  panel.bound = undefined
  panel.hint = hint
  lastHistory = undefined
  lastStatus = ''
  report('BLOCKED')
}

function report(status: 'BLOCKED' | 'BUFFERING' | 'READY', duration?: number, seek = false) {
  const view = room?.getView()
  const state = view?.state
  if (!view || !state?.url || view.reconnecting || view.error) return
  const key = [status, state.round, duration, seek].join(':')
  if (lastStatus === key) return
  lastStatus = key
  if (status === 'READY' && duration) room?.ready(state.mediaId, duration, { seek, rates: [...rates] })
  else if (status !== 'READY') room?.report(state.mediaId, state.round, status)
}

function sync(immediate: boolean) {
  const view = room?.getView()
  const state = view?.state
  if (!state || !room || panel.bound === undefined || !state.itemId) return
  if (view.history !== lastHistory || lastRound !== state.round) {
    lastHistory = view.history
    const cues = view.history.entries.filter(m => m.kind === 'danmaku' && m.itemId === state.itemId)
    send({ type: 'overlay', cues, preferences: panel.preferences, itemId: state.itemId })
  }
  lastRound = state.round
  send({ type: 'sync', round: state.round, phase: state.phase, position: room.position(state),
    rate: state.rate, start: state.positionSec, immediate, offline: view.reconnecting })
}

function onPlayer(event: FromPlayer) {
  const view = room?.getView()
  const state = view?.state
  if (!state || !view.welcome || !room) return
  if (event.type === 'unavailable') {
    release({
      web: '当前是 SyncReel 网页，请使用网页控制，或在另一个视频标签页打开扩展。',
      changed: '播放器或片源已变化，请重新选择并核对影片。',
      failed: '播放器不可用，请检查播放权限和视频格式。',
    }[event.reason])
  } else if (event.type === 'list') {
    panel.candidates = event.candidates
    panel.hint = panel.candidates.length ? '请选择主播放器，并确认是同一集、同一剪辑版本。' : '没有找到已加载的 HTML5 点播视频。请先在页面播放。'
  } else if (panel.bound !== undefined && !view.reconnecting) {
    if (event.type === 'ready') {
      if (!Number.isFinite(event.duration) || event.duration <= 0 ||
        (state.duration && Math.abs(state.duration - event.duration) > 0.5)) {
        release('影片时长不一致，请核对版本。')
      } else {
        panel.hint = ''
        report('READY', event.duration, event.seek)
      }
    } else if (event.round === state.round) {
      if (event.type === 'blocked') {
        panel.hint = '请在视频页手动播放一次以恢复跟随。'
        report('BLOCKED')
      } else if (event.type === 'waiting') report('BUFFERING')
      else if (event.type === 'ended') room.ended(state.mediaId)
      else if (event.type === 'intent') {
        const parsed = action.safeParse(event.action)
        if (parsed.success && (view.welcome.host || !view.welcome.roster.hostOnly)) room.control(parsed.data)
        else sync(true)
      }
    }
  }
  publish()
}

async function scan() {
  const tabId = selected
  const state = room?.getView().state
  if (tabId === undefined || !state?.url) {
    panel.hint = '请先选片，再从目标视频标签页点击扩展图标。'
    return publish()
  }
  release('正在识别当前标签页…')
  const id = panel.scan
  const owner = room
  try {
    const [target] = await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] })
    if (id !== panel.scan || room !== owner || selected !== tabId) return
    if (!target.documentId) throw new Error()
    const port = player = chrome.tabs.connect(tabId, { name: 'player', documentId: target.documentId })
    port.onMessage.addListener((event: FromPlayer) => { if (player === port) onPlayer(event) })
    port.onDisconnect.addListener(() => {
      if (player !== port) return
      player = undefined
      release('视频页已断开，请重新连接播放器。')
      publish()
    })
    send({ type: 'scan', url: state.url })
  } catch {
    if (id === panel.scan && room === owner) release('无法访问当前标签页。请在普通视频页重新点击扩展图标并授权。')
  }
  publish()
}

function stop(hint = '') {
  generation++
  clearInterval(timer)
  room?.leave()
  room = undefined
  release()
  previousKey = lastMedia = ''
  lastRound = 0
  panel = { ...initial(), hint }
  void chrome.storage.session.remove('seat')
  publish()
}

async function enter(server: string, request: Hello) {
  if (room) return
  const attempt = ++generation
  const allowed = await chrome.permissions.contains(permission(server))
  if (attempt !== generation) return
  if (!allowed) return stop('未获得该房间服务器的访问权限。')
  panel.server = server
  panel.hint = ''
  const session = room = new Session({ server, hello: request })
  session.subscribe(() => {
    if (session !== room) return
    const { welcome, state, error, reconnecting } = session.getView()
    if (error) return stop(error)
    if (!welcome || !state) return publish()
    const resumed = welcome.resumeKey !== previousKey
    if (resumed) {
      previousKey = welcome.resumeKey
      lastStatus = ''
      void chrome.storage.session.set({ seat: { server, roomId: welcome.roomId, resumeKey: previousKey } })
    }
    if (state.mediaId !== lastMedia) {
      release(lastMedia && state.url ? '已切换影片，请重新确认播放器。' : '')
      lastMedia = state.mediaId
    }
    if (panel.bound === undefined && !reconnecting) report('BLOCKED')
    const self = welcome.roster.members.find(m => m.id === welcome.memberId)
    if (panel.bound !== undefined && self?.status === 'blocked' && lastStatus.startsWith('READY') && session.getView().notice) {
      release('影片时长不一致，请重新核对片源。')
    }
    if (state !== panel.view?.state || resumed || reconnecting || panel.view?.reconnecting) sync(true)
    else if (lastHistory !== session.getView().history) sync(false)
    publish()
  })
  timer = setInterval(() => {
    sync(false)
    if (panels.size && session.getView().state?.phase === 'playing') publish()
  }, 2000)
  publish()
}

function command(message: Command) {
  if (message.type === 'exit') return stop()
  if (message.type === 'create') return void enter(endpoint(message.server), { ...hello, type: 'CREATE', url: message.url })
  if (message.type === 'join') {
    const { server, roomId, key } = message.invite
    return void enter(endpoint(server), { ...hello, type: 'JOIN', roomId, key })
  }
  const view = room?.getView()
  const state = view?.state
  if (!room || !state || !view.welcome || ('mediaId' in message && message.mediaId !== state.mediaId)) return
  if (message.type === 'settings') {
    panel.preferences = message.preferences
    lastHistory = undefined
    sync(false)
  } else if (message.type === 'release') release()
  else if (!view.reconnecting) {
    switch (message.type) {
      case 'manage': return room.manage(message.action)
      case 'queue': return room.editQueue(message.action, message.expected)
      case 'post': return room.post(message.text, message.danmaku)
      case 'control': if (panel.bound !== undefined) room.control(message.action); return
      case 'scan': return void scan()
      case 'bind':
        if (!player || message.scan !== panel.scan || !panel.candidates.some(c =>
          c.index === message.index && (!state.duration || Math.abs(state.duration - c.duration) <= 0.5))) return
        panel.bound = message.index
        panel.candidates = []
        panel.hint = ''
        send({ type: 'bind', index: message.index })
        sync(true)
    }
  }
  publish()
}

// The toolbar action grants temporary access to exactly this tab. A panel
// cannot supply arbitrary tab IDs or connect through a website message.
chrome.action.onClicked.addListener(async tab => {
  selected = tab.id
  if (panel.candidates.length) release()
  const [existing] = await chrome.runtime.getContexts({ documentUrls: [panelUrl] })
  if (existing) await chrome.windows.update(existing.windowId, { focused: true })
  else await chrome.windows.create({ type: 'popup', url: panelUrl, width: 452, height: 760 })
  publish()
})

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'panel' || port.sender?.id !== chrome.runtime.id || port.sender.url !== panelUrl) return port.disconnect()
  panels.add(port)
  port.onDisconnect.addListener(() => panels.delete(port))
  port.onMessage.addListener((message: Command & { sessionId?: string }) => {
    if (message.sessionId === room?.getView().state?.sessionId) command(message)
  })
  publish()
})

chrome.permissions.onRemoved.addListener(async () => {
  const server = panel.server
  if (server && !await chrome.permissions.contains(permission(server)) && server === panel.server) {
    stop('已撤销服务器权限，已退出房间。')
  }
})

// Session storage is cleared on browser restart. Never persist secrets to disk
// or silently re-inject a player after the service worker is restarted.
const startup = generation
void chrome.storage.session.get('seat').then(({ seat }) => {
  if (!seat || typeof seat !== 'object' || startup !== generation) return
  const { server, ...data } = seat as Record<string, unknown>
  const request = clientMessage.safeParse({ ...data, ...hello, type: 'RESUME' })
  if (request.success && request.data.type === 'RESUME' && typeof server === 'string') {
    void enter(endpoint(server), request.data)
  }
})
