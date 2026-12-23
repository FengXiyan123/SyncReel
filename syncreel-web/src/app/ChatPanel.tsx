import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CaretDownIcon, ChatCircleDotsIcon, SlidersHorizontalIcon } from '@phosphor-icons/react'
import type { Session } from '@syncreel/shared/client'
import type { Preferences } from '@syncreel/shared/danmaku'
import { plainText, textLimit, type Entry } from '@syncreel/shared/messages'
import type { Welcome } from '@syncreel/shared/protocol'
import { youtubeId, type Snapshot } from '@syncreel/shared/timeline'
import { time } from '../player/time'
import { Modal } from './Modal'

type SettingsProps = {
  preferences: Preferences
  change: (next: Preferences) => void
  welcome: Welcome
  entries: Entry[]
}

function Settings({ preferences, change, welcome, entries }: SettingsProps) {
  const people = new Map<string, string>()
  for (const item of entries) if (item.kind !== 'system') people.set(item.memberId, item.name)
  for (const member of welcome.roster.members) people.set(member.id, member.name)
  people.delete(welcome.memberId)
  const { blocked } = preferences
  return <div className="grid gap-4 text-sm">
    <label>显示弹幕<input type="checkbox" checked={preferences.enabled}
      onChange={e => change({ ...preferences, enabled: e.target.checked })} /></label>
    {([
      ['fontSize', '字号', [16, 20, 24, 28], ' px'],
      ['opacity', '不透明度', [30, 50, 70, 90, 100], '%'],
      ['density', '密度', [1, 2, 4, 6, 8], ' 行'],
      ['area', '显示区域', [25, 50, 75, 100], '%'],
    ] as const).map(([key, label, values, unit]) =>
      <label key={key}>{label}<select className="speed" value={preferences[key]}
        onChange={e => change({ ...preferences, [key]: Number(e.target.value) })}>
        {values.map(value => <option key={value} value={value}>{key === 'area' && value < 100 ? '顶部 ' : ''}{value}{unit}</option>)}
      </select></label>)}
    <div className="border-t border-white/10 pt-3">
      <p className="mb-2 text-slate-400">个人屏蔽 · 本页隐藏对方的聊天和弹幕</p>
      {!people.size && <span>暂无其他成员</span>}
      {[...people].map(([id, name]) => <label className="min-h-9" key={id}>屏蔽{name}
        <input type="checkbox" checked={blocked.includes(id)} onChange={e => change({ ...preferences,
          blocked: e.target.checked ? [...blocked, id] : blocked.filter(value => value !== id) })} />
      </label>)}
    </div>
  </div>
}

const timestamp = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

type Props = SettingsProps & { state: Snapshot; session: Pick<Session, 'control' | 'post'>; offline: boolean }

export function ChatPanel({ session, state, welcome, entries, preferences, change, offline }: Props) {
  const [open, setOpen] = useState(true)
  const [settings, setSettings] = useState(false)
  const [text, setText] = useState('')
  const [danmaku, setDanmaku] = useState(false)
  const [following, setFollowing] = useState(true)
  const list = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const latest = entries.at(-1)?.seq ?? 0
  const [read, setRead] = useState(latest)
  const { roster, memberId, host } = welcome
  const self = roster.members.find(m => m.id === memberId)!
  const ready = self.status === 'ready' && !!state.duration
  const canSeek = ready && !offline && roster.controls.seek && (host || !roster.hostOnly)
  const visible = entries.filter(m => m.kind === 'system' || !preferences.blocked.includes(m.memberId))
  const unread = visible.filter(m => m.seq > read && m.kind !== 'system' && m.memberId !== memberId).length
  const locked = offline || self.muted || (danmaku && !ready)
  const valid = plainText.safeParse(text).success

  useEffect(() => {
    if (!open || !following) return
    let visible = false
    function markRead() {
      if (visible && !document.hidden) setRead(latest)
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      markRead()
    })
    observer.observe(end.current!)
    document.addEventListener('visibilitychange', markRead)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', markRead)
    }
  }, [latest, open, following])
  useLayoutEffect(() => {
    const log = list.current!
    if (!following || !open) return
    log.scrollTop = log.scrollHeight
  }, [latest, following, open, preferences])

  return <section className="room-panel chat">
    <div className="flex items-center justify-between">
      <button className="min-h-9 font-semibold" aria-expanded={open} onClick={() => {
        setOpen(!open)
        setFollowing(true)
      }}>
        <ChatCircleDotsIcon className="text-orange-300" />聊天室
        {!!unread && <span className="unread">{unread} 未读</span>}
        <CaretDownIcon className={open ? '' : '-rotate-90'} />
      </button>
      <button className="icon" aria-label="弹幕设置" title="弹幕设置与个人屏蔽" onClick={() => setSettings(true)}>
        <SlidersHorizontalIcon />
      </button>
    </div>
    <div hidden={!open}>
      <div className="chat-log" role="log" aria-label="房间消息" ref={list} onScroll={e => {
        const log = e.currentTarget
        setFollowing(log.scrollHeight - log.scrollTop - log.clientHeight < 12)
      }}>
        {visible.map(m => {
          const stamp = <time>{timestamp.format(m.sentAt)}</time>
          if (m.kind === 'system') return <p className="system" key={m.id}>{stamp} {m.text}</p>
          const index = m.kind === 'danmaku' ? state.queue!.items.findIndex(item => item.itemId === m.itemId) : -1
          return <div key={m.id}>
            <div className="flex items-center gap-2 text-xs">
              <bdi className={`truncate ${m.memberId === memberId ? 'text-orange-300' : 'text-sky-200'}`}>{m.name}</bdi>
              {stamp}
            </div>
            <p>{m.kind === 'danmaku' && <button className="cue-link" title="跳转全房进度到这条弹幕"
              disabled={!canSeek || m.itemId !== state.itemId || m.positionSec > state.duration}
              onClick={() => session.control({ type: 'SEEK', value: m.positionSec })}>
              弹幕 · {index < 0 ? '已移除' : `#${index + 1}`} {time(m.positionSec)}
            </button>}<bdi>{m.text}</bdi></p>
          </div>
        })}
        <div ref={end} className="h-px" />
      </div>
      {!following && <button className="example w-full" onClick={() => setFollowing(true)}>回到最新消息 ↓</button>}
      <form onSubmit={e => {
        e.preventDefault()
        if (valid && !locked && session.post(text, danmaku)) {
          setText('')
          setFollowing(true)
        }
      }}>
        <div className="my-2 flex items-center gap-3 text-sm">
          <button type="button" aria-pressed={!danmaku} onClick={() => setDanmaku(false)}>聊天</button>
          <button type="button" aria-pressed={danmaku} onClick={() => setDanmaku(true)}>弹幕</button>
          <span className="ml-auto text-xs text-slate-400">{text.length}/{textLimit}</span>
        </div>
        <div className="flex gap-2">
          <input aria-label="消息内容" className="url-field min-w-0 flex-1" maxLength={textLimit} autoComplete="off"
            placeholder={self.muted ? '你已被禁言' : danmaku ? '在当前进度发弹幕' : '和大家聊聊…'}
            value={text} onChange={e => setText(e.target.value)} disabled={self.muted} />
          <button className="primary compact" disabled={locked || !valid}>发送</button>
        </div>
        {danmaku && !ready && <p className="mt-2 text-xs text-orange-200">视频就绪后可发弹幕，现在可以聊天。</p>}
        {danmaku && ready && youtubeId(state.url) && <p className="mt-2 text-xs text-slate-400">嵌入播放时，弹幕仅在聊天室显示。</p>}
      </form>
    </div>
    {settings && <Modal title="弹幕设置" close={() => setSettings(false)}>
      <Settings preferences={preferences} change={change} entries={entries} welcome={welcome} />
    </Modal>}
  </section>
}
