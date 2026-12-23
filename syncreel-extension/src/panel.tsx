import { useState, useSyncExternalStore } from 'react'
import { endpoint, inviteUrl, parseInvite, type Invitation } from '@syncreel/shared/protocol'
import { mediaUrl } from '@syncreel/shared/timeline'
import { ChatPanel } from '../../syncreel-web/src/app/ChatPanel'
import { RoomPanel } from '../../syncreel-web/src/app/RoomPanel'
import { QueuePanel } from '../../syncreel-web/src/app/QueuePanel'
import { ServerForm } from '../../syncreel-web/src/app/ServerForm'
import { listServers, remember } from '../../syncreel-web/src/app/servers'
import { Modal } from '../../syncreel-web/src/app/Modal'
import { time } from '../../syncreel-web/src/player/time'
import { permission, type Command, type PanelState } from './bridge'
import './panel.css'

type Send = (command: Command) => void
const port = chrome.runtime.connect({ name: 'panel' })
let current: PanelState | undefined
const subscribers = new Set<() => void>()
port.onMessage.addListener((state: PanelState) => {
  current = state
  subscribers.forEach(listener => listener())
})
port.onDisconnect.addListener(() => location.reload())
function subscribe(listener: () => void) {
  subscribers.add(listener)
  return () => subscribers.delete(listener)
}

async function authorize(server: string) {
  if (!await chrome.permissions.request(permission(server))) throw new Error('未授权访问此服务器。')
}

function Lobby({ send }: { send: Send }) {
  const [server, setServer] = useState(() => listServers()[0])
  const [editing, setEditing] = useState(false)
  const [link, setLink] = useState('')
  const [url, setUrl] = useState('')
  const [invite, setInvite] = useState<Invitation>()
  const [error, setError] = useState('')
  async function enter(join?: Invitation) {
    try {
      setError('')
      if (join) {
        await authorize(join.server)
        remember(listServers().find(s => s.url === join.server) ?? { name: new URL(join.server).host, url: join.server })
        send({ type: 'join', invite: join })
      } else {
        if (!server) return setEditing(true)
        const parsed = mediaUrl.safeParse(url)
        if (url.trim() && !parsed.success) throw new Error('请提供不含查询参数或凭据的 HTTPS 视频地址。')
        await authorize(server.url)
        send({ type: 'create', server: server.url, url: parsed.data })
      }
    } catch {
      setError('请核对视频地址，并允许扩展访问选定的服务器。')
      setInvite(undefined)
    }
  }
  return <>
    <h1>一起看电影<span>。</span></h1>
    <p className="sub">从当前标签页连接播放器，或先和朋友选片。</p>
    <section className="room-panel grid gap-3">
      <div className="row">
        <strong className="truncate">{server?.name || '房间服务'}</strong>
        <button className="example shrink-0" onClick={() => setEditing(true)}>选择服务器</button>
      </div>
      {server && <p className="sub break-all">{server.url}</p>}
      <input aria-label="视频直链" className="url-field" placeholder="可分享的 HTTPS 片源 · 可留空"
        value={url} onChange={e => setUrl(e.target.value)} />
      <button className="primary compact" onClick={() => void enter()}>创建房间</button>
    </section>
    <form className="room-panel grid gap-3" onSubmit={e => {
      e.preventDefault()
      try { setInvite(parseInvite(link.trim())); setError('') }
      catch (error) { setError((error as Error).message) }
    }}>
      <strong>加入朋友的房间</strong>
      <input aria-label="邀请链接" className="url-field" placeholder="粘贴网页链接或扩展邀请" autoComplete="off"
        value={link} onChange={e => setLink(e.target.value)} />
      <button className="secondary compact" disabled={!link.trim()}>查看邀请</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <p className="sub mt-4">服务方可见共享地址和发言。每房最多保留 100 条消息、最长 24 小时。</p>
    <p className="sub mt-2 break-all select-all">扩展来源：{location.origin}</p>
    {editing && <Modal title="选择服务器" close={() => setEditing(false)}>
      <ServerForm current={server} authorize={authorize} select={value => {
        remember(value)
        setServer(value)
        setEditing(false)
      }} />
    </Modal>}
    {invite && <Modal title="确认加入房间" close={() => setInvite(undefined)}>
      <p>核对服务器后再连接。服务方可看到共享片源、昵称和消息。</p>
      <p className="my-4 break-all text-orange-200">{invite.server}</p>
      <div className="row">
        <button className="quiet" onClick={() => setInvite(undefined)}>取消</button>
        <button className="primary compact" onClick={() => void enter(invite)}>确认加入</button>
      </div>
    </Modal>}
  </>
}

function Invite({ invite }: { invite: Invitation }) {
  const [web, setWeb] = useState(localStorage.getItem('web') ?? '')
  const [feedback, setFeedback] = useState('')
  const [manual, setManual] = useState('')
  async function copy() {
    let link: string
    try {
      const base = web.trim() ? endpoint(web.trim()) : ''
      link = base ? inviteUrl(base, invite) : new URL(inviteUrl(location.href, invite)).hash
      localStorage.setItem('web', base)
    } catch { return setFeedback('请填写可信的 HTTPS 网页首页地址，或留空。') }
    try {
      await navigator.clipboard.writeText(link)
      setFeedback('已复制')
    } catch { setManual(link) }
  }
  return <div className="mt-3">
    <input className="url-field" aria-label="网页首页" placeholder="可选：你的 SyncReel 网页首页地址"
      value={web} onChange={e => { setWeb(e.target.value); setManual(''); setFeedback('') }} />
    <p className="sub mt-2">填写可信首页可生成可点击链接。留空时，朋友在网页或扩展粘贴邀请即可加入。</p>
    <div className="row"><button className="example" onClick={() => void copy()}>复制邀请链接</button>{feedback}</div>
    {manual && <input aria-label="手动复制邀请" className="url-field" readOnly value={manual} onFocus={e => e.target.select()} />}
  </div>
}

function Room({ panel, send }: { panel: PanelState; send: Send }) {
  const { welcome, state, history, reconnecting, notice } = panel.view!
  const [tab, setTab] = useState('聊天')
  const [invite, setInvite] = useState(false)
  const [preview, setPreview] = useState<number>()
  if (!welcome || !state) return <p role="status">正在连接房间服务…</p>
  const { mediaId } = state
  const { host, roster, memberId, inviteKey } = welcome
  const self = roster.members.find(m => m.id === memberId)!
  const bound = panel.bound !== undefined
  const locked = reconnecting || !bound || !state.duration || !['ready', 'buffering'].includes(self.status) ||
    (!host && roster.hostOnly)
  const playing = state.intent === 'play'
  const web = roster.members.some(m => m.client === 'web' && m.status !== 'offline')
  return <>
    <div className="row">
      <strong>{reconnecting ? '正在重连…' : `${welcome.count} / 5 在线 · ${host ? '房主' : '成员'}`}</strong>
      {inviteKey && <button className="example" onClick={() => setInvite(!invite)}>邀请朋友</button>}
    </div>
    <p className="sub break-all">{panel.server}</p>
    {invite && inviteKey && <Invite key={inviteKey} invite={{ server: panel.server!, roomId: welcome.roomId, key: inviteKey }} />}
    <section className="room-panel">
      <p className="truncate text-sm" title={state.url}>{state.url || '待选片 · 请在队列添加并选片'}</p>
      <div className="row mt-2">
        <button className="primary compact" disabled={reconnecting || !state.url}
          onClick={() => send({ type: 'scan', mediaId })}>连接当前播放器</button>
        {bound && <button className="quiet" onClick={() => send({ type: 'release', mediaId })}>断开视频 {panel.bound! + 1}</button>}
      </div>
      {web && <p className="sub mt-2">房内有网页端。同一设备请只选一个控制端：保留网页控制时，请断开扩展播放器。</p>}
      {panel.hint && <p role="status" className="my-2 text-sm text-orange-200">{panel.hint}</p>}
      {panel.candidates.map(c => {
        const mismatch = !!state.duration && Math.abs(c.duration - state.duration) > 0.5
        return <div className="row my-2 border-t border-white/10 pt-2" key={c.index}>
          <div>视频 {c.index + 1} · {time(c.duration)}
            <p className="sub">{c.width} × {c.height} · {mismatch ? '时长不符' : c.exact ? '地址一致' : '不同地址，请核对'}</p>
          </div>
          <button className="secondary compact" disabled={mismatch || reconnecting}
            onClick={() => send({ type: 'bind', mediaId, scan: panel.scan, index: c.index })}>确认同版并连接</button>
        </div>
      })}
      {bound && <>
        <div className="row text-xs tabular-nums">
          {time(preview ?? panel.position)}
          <input aria-label="进度" className="min-w-0 flex-1" type="range" step="0.1" min="0" max={state.duration}
            disabled={locked || !roster.controls.seek} value={preview ?? panel.position}
            onChange={e => setPreview(e.target.valueAsNumber)}
            onPointerUp={e => { send({ type: 'control', mediaId, action: { type: 'SEEK', value: e.currentTarget.valueAsNumber } }); setPreview(undefined) }}
            onPointerCancel={() => setPreview(undefined)}
            onKeyUp={() => { if (preview !== undefined) send({ type: 'control', mediaId, action: { type: 'SEEK', value: preview } }); setPreview(undefined) }} />
          {time(state.duration)}
        </div>
        <div className="row">
          <button className="example" disabled={locked}
            onClick={() => send({ type: 'control', mediaId, action: { type: playing ? 'PAUSE' : 'PLAY' } })}>{playing ? '暂停' : '播放'}</button>
          <select className="speed" aria-label="播放倍速" disabled={locked} value={state.rate}
            onChange={e => {
              const value = roster.controls.rates.find(r => r === Number(e.target.value))
              if (value) send({ type: 'control', mediaId, action: { type: 'RATE', value } })
            }}>{roster.controls.rates.map(r => <option key={r} value={r}>{r}×</option>)}</select>
        </div>
      </>}
    </section>
    {notice && <p role="alert">{notice}</p>}
    <nav>{['聊天', '队列', '成员'].map(name =>
      <button key={name} aria-pressed={name === tab} onClick={() => setTab(name)}>{name}</button>)}</nav>
    <div hidden={tab !== '聊天'}>
      <ChatPanel session={{
        control: action => send({ type: 'control', action, mediaId }),
        post: (text, danmaku) => { send({ type: 'post', text, danmaku, mediaId }); return true },
      }} state={state} welcome={welcome} offline={reconnecting} entries={history.entries} preferences={panel.preferences}
        change={preferences => send({ type: 'settings', preferences })} />
    </div>
    {tab === '队列' && <QueuePanel session={{ editQueue: (action, expected = state) => send({ type: 'queue', action, expected }) }}
      state={state} welcome={welcome} disabled={reconnecting} />}
    {tab === '成员' && <RoomPanel session={{ manage: action => send({ type: 'manage', action }) }}
      welcome={welcome} disabled={reconnecting} />}
    <p className="sub mt-4">关闭面板继续同步。换标签页时，请在目标页点击扩展图标。</p>
    <button className="quiet" onClick={() => {
      send({ type: 'exit' })
      void chrome.permissions.remove(permission(panel.server!))
    }}>退出并撤销服务器授权</button>
  </>
}

export function App() {
  const panel = useSyncExternalStore(subscribe, () => current)
  const send: Send = message => port.postMessage({ ...message, sessionId: panel?.view?.state?.sessionId })
  if (!panel) return <p>正在启动…</p>
  return <main>
    <div className="row mb-4">
      <strong className="brand"><span>▶</span>SyncReel</strong>
      {panel.server && <button className="quiet" onClick={() => send({ type: 'exit' })}>退出房间</button>}
    </div>
    {panel.server ? <Room panel={panel} send={send} /> : <>
      {panel.hint && <p role="alert">{panel.hint}</p>}
      <Lobby send={send} />
    </>}
  </main>
}
