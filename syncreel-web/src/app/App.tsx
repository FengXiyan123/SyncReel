import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Snapshot } from '@syncreel/shared/timeline'
import { QueuePanel } from './QueuePanel'
import {
  ArrowLeftIcon, CheckIcon, CopyIcon, FilmSlateIcon, PlayIcon, QuestionIcon,
  ShieldCheckIcon,
} from '@phosphor-icons/react'
import { Session } from '@syncreel/shared/client'
import { defaults as displayDefaults } from '@syncreel/shared/danmaku'
import { ChatPanel } from './ChatPanel'
import { inviteUrl, parseInvite, version, type Hello, type Invitation } from '@syncreel/shared/protocol'
import { Playback } from './Playback'
import { SourceForm } from './SourceForm'
import { ServerForm } from './ServerForm'
import { defaults, listServers, remember } from './servers'
import { RoomPanel } from './RoomPanel'
import { Modal } from './Modal'

type Entry = { mode: 'solo'; url: string } | { mode: 'online'; server: string; hello: Hello }
type Route = Entry | { mode: 'confirm'; invite: Invitation } | { mode: 'invalid'; error: string }
const hello = { version, client: 'web' as const, capabilities: ['play', 'seek', 'rate'] as Hello['capabilities'] }

function Identity() {
  return <div className="brand"><span><PlayIcon weight="fill" /><PlayIcon weight="fill" /></span>SyncReel</div>
}

function Home({ open }: { open: (entry: Route) => void }) {
  const [help, setHelp] = useState(false)
  const [server, setServer] = useState(() => listServers()[0] ?? defaults()[0])
  const [settings, setSettings] = useState(false)
  const [join, setJoin] = useState(false)
  const [link, setLink] = useState('')
  return (
    <div className="home">
      <header><Identity />
        <button className="quiet" onClick={() => setHelp(true)}><QuestionIcon />使用帮助</button>
      </header>
      <main>
        <h1>一起看电影<span>。</span></h1>
        <p className="subtitle">邀请最多 4 位朋友，同步播放、暂停、调速和跳转。</p>
        <SourceForm onSubmit={(url, solo) => {
          if (solo) open({ mode: 'solo', url })
          else if (!server) setSettings(true)
          else open({ mode: 'online', server: server.url, hello: { ...hello, type: 'CREATE', url: url || undefined } })
        }} />
        <div className="mt-3 flex items-center justify-between gap-4">
          <button className="quiet min-w-0" aria-label="选择服务器" title={server?.url} onClick={() => setSettings(true)}>
            <span className="truncate">{server ? `${server.name} · ${new URL(server.url).host}` : '选择服务器'}</span> ▾
          </button>
          <button className="example shrink-0" onClick={() => setJoin(true)}>加入房间</button>
        </div>
        <p className="note"><ShieldCheckIcon size={17} />无需登录，每个人独立加载视频</p>
      </main>
      {settings && <Modal title="选择服务器" close={() => setSettings(false)}>
        <ServerForm current={server} select={value => {
          remember(value)
          setServer(value)
          setSettings(false)
        }} />
      </Modal>}
      {join && <Modal title="加入房间" close={() => setJoin(false)}>
        <form className="grid gap-4" onSubmit={e => { e.preventDefault(); open(invited(link.trim())) }}>
          <input className="url-field" aria-label="邀请链接" autoComplete="off" placeholder="粘贴完整邀请链接"
            value={link} onChange={e => setLink(e.target.value)} />
          <button className="primary">查看邀请</button>
        </form>
      </Modal>}
      {help && <Modal title="使用帮助" close={() => setHelp(false)}>
        <ol className="grid list-decimal gap-4 pl-5 leading-7 text-slate-200">
          <li>粘贴所有人都能访问的 HTTPS 视频直链、HLS / DASH 点播清单或允许嵌入的 YouTube 链接。其他网页请换用直链。</li>
          <li>选择信任的服务器并创建房间，复制邀请链接发给朋友。持有链接的人可加入并获取视频地址。</li>
          <li>朋友打开链接后即可同步控制。若浏览器阻止播放，点「进入观影」即可跟上进度。音量和全屏只影响自己。</li>
          <li>在聊天室选择聊天或弹幕。服务方及之后加入的成员能看到共享地址、发言和昵称。房间最多保留 100 条记录，最长 24 小时。</li>
          <li>断线自动重连，席位保留 60 秒。房主返回首页会自动交接，也可先指定新房主。</li>
        </ol>
      </Modal>}
    </div>
  )
}

function CopyInvite({ url }: { url: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  useEffect(() => {
    if (status !== 'copied') return
    const id = setTimeout(() => setStatus('idle'), 2200)
    return () => clearTimeout(id)
  }, [status])
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setStatus('copied')
    } catch {
      setStatus('manual')
    }
  }
  return <>
    <button className="primary compact" onClick={copy}>{status === 'copied'
      ? <><CheckIcon />已复制</> : <><CopyIcon />复制邀请链接</>}</button>
    {status === 'manual' && <Modal title="请手动复制邀请链接" close={() => setStatus('idle')}>
      <input className="w-full rounded-lg bg-black/40 p-3" readOnly aria-label="邀请链接"
        value={url} onFocus={e => e.target.select()} />
    </Modal>}
  </>
}

function Theater({ session, server }: { session: Session; server?: string }) {
  const { state, count, welcome, error, notice, reconnecting } = useSyncExternalStore(session.subscribe, session.getView)
  const [replace, setReplace] = useState<Snapshot>()
  const [preferences, change] = useState(displayDefaults)
  const inviteKey = welcome?.inviteKey
  const resumeKey = welcome?.resumeKey
  const roomId = welcome?.roomId
  useEffect(() => {
    if (!roomId || !resumeKey || !server) return
    if (inviteKey) history.replaceState(null, '', inviteUrl(location.href, { server, roomId, key: inviteKey }))
    try {
      sessionStorage.setItem('seat', JSON.stringify({ server, roomId, resumeKey }))
    } catch { /* Without tab storage, a guest can still use the original invitation. */ }
  }, [server, roomId, resumeKey, inviteKey])
  if (error) return <Failure text={error} />
  if (!state) return <p role="status" className="center">正在连接房间服务…</p>
  const connected = count > 1
  const canControl = !reconnecting && (session.host || !welcome?.roster.hostOnly)
  return <main className="theater" data-syncreel-player>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-xl font-semibold">{session.solo ? '单人播放' : '多人放映室'}</h1>
      <div className="flex flex-wrap items-center gap-4">
        {session.host && <button className="quiet" disabled={reconnecting} onClick={() => setReplace(state)}><FilmSlateIcon />{state.url ? '更换视频' : '选择视频'}</button>}
        {!reconnecting && welcome?.inviteKey && server && <CopyInvite key={welcome.inviteKey} url={inviteUrl(location.href,
          { server, roomId: welcome.roomId, key: welcome.inviteKey })} />}
      </div>
    </div>
    <div className={welcome ? 'cinema' : undefined}>
      <div className="min-w-0">
        {state.url ? <Playback key={state.mediaId} session={session} state={state} canControl={canControl}
          offline={reconnecting} preferences={preferences} /> :
          <section className="player grid min-h-48 place-items-center text-slate-300">待选片 · 添加视频后由房主选择播放</section>}
        {notice && <p role="alert">{notice}</p>}
        {server && <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-slate-300">
          <span className={`size-2 rounded-full ${connected && !reconnecting ? 'bg-emerald-300' : 'bg-orange-300'}`} />
          {reconnecting ? '连接中断，正在重连…' :
            connected ? `已连接 · ${count} / 5 · 你是${session.host ? '房主' : '成员'}` :
              session.host ? '等待朋友加入 · 1 / 5' : '等待房主恢复 · 1 / 5'}
          <span className="break-all text-slate-400">{server}</span>
        </p>}
        {welcome && state.queue && <QueuePanel state={state} session={session} welcome={welcome} disabled={reconnecting} />}
      </div>
      {welcome && <div className="min-w-0">
        <ChatPanel session={session} state={state} welcome={welcome} offline={reconnecting}
          entries={session.getView().history.entries} preferences={preferences} change={change} />
        <RoomPanel session={session} welcome={welcome} disabled={reconnecting} />
      </div>}
    </div>
    {replace && session.host && !reconnecting && <Modal title="更换视频" close={() => setReplace(undefined)}>
      <SourceForm mode={session.solo ? 'solo' : 'room'} onSubmit={url => { session.change(url, replace); setReplace(undefined) }} />
    </Modal>}
  </main>
}

function Failure({ text }: { text: string }) {
  return <div className="center">
    <p role="alert">{text}</p>
    <button className="secondary" onClick={() => { clearSeat(); location.reload() }}>通过邀请重新加入</button>
  </div>
}

function Watch({ entry, exit }: { entry: Route; exit: () => void }) {
  const [room, setRoom] = useState<Session>()
  useEffect(() => {
    if (!window.isSecureContext || entry.mode === 'invalid' || entry.mode === 'confirm') return
    let active: Session | undefined
    let disposed = false
    queueMicrotask(() => {
      if (disposed) return
      active = new Session(entry)
      setRoom(active)
    })
    const offline = () => active?.offline()
    const wake = () => { if (!document.hidden) active?.wake() }
    window.addEventListener('offline', offline)
    window.addEventListener('online', wake)
    window.addEventListener('pageshow', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      disposed = true
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', wake)
      window.removeEventListener('pageshow', wake)
      document.removeEventListener('visibilitychange', wake)
      active?.leave()
    }
  }, [entry])
  return <div className="watch">
    <header><Identity /><button className="quiet" onClick={exit}><ArrowLeftIcon />返回首页</button></header>
    {!window.isSecureContext ? <Failure text="请通过 HTTPS 或 localhost 打开本页面。" />
      : entry.mode === 'invalid' ? <Failure text={entry.error} />
      : room ? <Theater session={room} server={entry.mode === 'online' ? entry.server : undefined} />
      : <p role="status" className="center">正在准备放映室…</p>}
  </div>
}

function invited(text: string): Route {
  try {
    return { mode: 'confirm', invite: parseInvite(text) }
  } catch (e) {
    return { mode: 'invalid', error: e instanceof Error ? e.message : '邀请链接无效。' }
  }
}

function initial(): Route | null {
  if (!location.hash) return null
  const route = invited(location.hash)
  if (route.mode !== 'confirm') return route
  const { server, roomId } = route.invite
  try {
    const seat = JSON.parse(sessionStorage.getItem('seat') ?? 'null')
    if (seat?.server === server && seat.roomId === roomId && typeof seat.resumeKey === 'string') {
      return { mode: 'online', server, hello: { ...hello, type: 'RESUME', roomId, resumeKey: seat.resumeKey } }
    }
  } catch { /* Continue with the invitation when tab storage is unavailable. */ }
  return route
}

function clearSeat() {
  try { sessionStorage.removeItem('seat') } catch { /* Tab storage unavailable. */ }
}

export default function App() {
  const [entry, setEntry] = useState(initial)
  useEffect(() => {
    const onHashChange = () => {
      clearSeat()
      setEntry(location.hash ? invited(location.hash) : null)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
  function exit() {
    clearSeat()
    history.replaceState(null, '', location.pathname + location.search)
    setEntry(null)
  }
  if (!entry) return <Home open={setEntry} />
  if (entry.mode === 'confirm') {
    const { server, roomId, key } = entry.invite
    return <div className="home"><Modal title="确认加入房间" close={exit}>
      <p>请确认你信任以下服务器。服务方可以看到共享视频地址和房间操作，房间发言及昵称最多保留 100 条、最长 24 小时。</p>
      <p className="my-5 break-all rounded-lg bg-black/30 p-4 text-orange-200">{server}</p>
      <div className="flex gap-3">
        <button className="secondary flex-1" onClick={exit}>取消</button>
        <button className="primary flex-1" onClick={() => {
          clearSeat()
          history.replaceState(null, '', inviteUrl(location.href, entry.invite))
          setEntry({ mode: 'online', server, hello: { ...hello, type: 'JOIN', roomId, key } })
        }}>确认加入</button>
      </div>
    </Modal></div>
  }
  return <Watch key={entry.mode} entry={entry} exit={exit} />
}
