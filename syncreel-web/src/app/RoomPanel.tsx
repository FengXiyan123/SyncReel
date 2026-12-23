import { useState } from 'react'
import { CrownSimpleIcon, PencilSimpleIcon, UserMinusIcon } from '@phosphor-icons/react'
import type { Session } from '@syncreel/shared/client'
import { nickname } from '@syncreel/shared/messages'
import type { Management, Status, Welcome } from '@syncreel/shared/protocol'
import { Modal } from './Modal'

const labels: Record<Status, string> = {
  loading: '加载中', ready: '已就绪', buffering: '缓冲中', offline: '离线保留', blocked: '播放受阻',
}

type Decision = { verb: string; detail: string; action: Management }
type Props = { session: Pick<Session, 'manage'>; welcome: Welcome; disabled: boolean }

export function RoomPanel({ session, welcome, disabled }: Props) {
  const { host, memberId, roster } = welcome
  const { members, hostOnly, strict, waitExpired } = roster
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [decision, confirm] = useState<Decision>()
  const valid = nickname.safeParse(name).success
  return <aside className="room-panel">
    <div className="flex items-center justify-between">
      <h2 className="font-semibold">房间成员</h2>
      <button className="example" disabled={disabled} onClick={() => {
        setName(members.find(m => m.id === memberId)?.name ?? '')
        setEditing(true)
      }}><PencilSimpleIcon size={16} />修改昵称</button>
    </div>
    <ul>
      {members.map(m => <li key={m.id} className="flex items-center gap-2 py-2">
        <span className="avatar">{Array.from(m.name)[0]}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 text-sm">
            <span className="truncate" title={m.name}>{m.name}</span>
            {m.id === memberId && <span className="shrink-0 text-slate-400">我</span>}
            {m.host && <span className="shrink-0 text-orange-300">房主</span>}
          </div>
          <div className={`text-xs ${m.status === 'ready' ? 'text-emerald-300' : 'text-slate-400'}`}>
            {labels[m.status]}{m.muted && ' · 已禁言'}
          </div>
        </div>
        {host && m.id !== memberId && <>
          <button className="quiet shrink-0" aria-label={`${m.muted ? '解除禁言' : '禁言'}${m.name}`}
            disabled={disabled} onClick={() => session.manage({ type: 'MUTE', memberId: m.id, muted: !m.muted })}>
            {m.muted ? '解禁' : '禁言'}
          </button>
          <button className="icon" title="转交房主" aria-label={`转交给${m.name}`}
            disabled={disabled || m.status === 'offline'} onClick={() => confirm({
              verb: '转交', detail: `将房主转交给「${m.name}」后，你会作为普通成员继续观影。`,
              action: { type: 'TRANSFER', memberId: m.id },
            })}><CrownSimpleIcon /></button>
          <button className="icon" title="移除成员" aria-label={`移除${m.name}`} disabled={disabled} onClick={() => confirm({
            verb: '移除', detail: `移除「${m.name}」并更新邀请链接，旧链接将失效。`,
            action: { type: 'KICK', memberId: m.id },
          })}><UserMinusIcon /></button>
        </>}
      </li>)}
    </ul>
    <div className="room-policy">
      {host ? <>
        <label>仅房主控制<input type="checkbox" disabled={disabled} checked={hostOnly}
          onChange={e => session.manage({ type: 'POLICY', hostOnly: e.target.checked })} /></label>
        <label>严格等待<input type="checkbox" disabled={disabled} checked={strict}
          onChange={e => session.manage({ type: 'POLICY', strict: e.target.checked })} /></label>
      </> : <div className="flex justify-between">
        <span>{hostOnly ? '仅房主控制' : '共同控制'}</span><span>{strict ? '严格等待' : '自由跟随'}</span>
      </div>}
      <p className="mt-2 text-xs leading-5 text-slate-400">
        {strict ? '有人持续缓冲时，全员等待。手动暂停后不会自动播放。' : '自由跟随：有人缓冲时，其他人继续播放。'}
      </p>
    </div>
    {host && waitExpired && <div className="my-3 text-sm">
      <p>已等待 30 秒，可继续等待或跳过本次缓冲。</p>
      <div className="flex justify-between">
        <button className="quiet" disabled={disabled} onClick={() => session.manage({ type: 'WAIT_MORE' })}>再等 30 秒</button>
        <button className="example" disabled={disabled} onClick={() => session.manage({ type: 'SKIP_WAIT' })}>跳过等待</button>
      </div>
    </div>}
    {host && <div className="mt-3 flex justify-between">
      <button disabled={disabled} className="quiet" onClick={() => confirm({
        verb: '更新', detail: '旧邀请链接将失效。已经加入的成员仍可继续观影。', action: { type: 'REVOKE' },
      })}>更新邀请</button>
      <button disabled={disabled} className="quiet text-rose-300" onClick={() => confirm({
        verb: '解散', detail: '所有成员将退出，当前邀请立即失效。', action: { type: 'CLOSE' },
      })}>解散房间</button>
    </div>}
    {editing && <Modal title="修改昵称" close={() => setEditing(false)}>
      <form className="grid gap-4" onSubmit={e => {
        e.preventDefault()
        if (!valid || disabled) return
        session.manage({ type: 'RENAME', name: name.trim() })
        setEditing(false)
      }}>
        <input className="url-field" aria-label="我的昵称" maxLength={20} value={name} onChange={e => setName(e.target.value)} />
        <button className="primary" disabled={!valid || disabled}>保存昵称</button>
      </form>
    </Modal>}
    {decision && host && <Modal title={`确认${decision.verb}`} close={() => confirm(undefined)}>
      <p className="break-words">{decision.detail}</p>
      <div className="mt-5 flex justify-end gap-4">
        <button className="quiet" onClick={() => confirm(undefined)}>取消</button>
        <button className="primary compact" disabled={disabled} onClick={() => {
          session.manage(decision.action)
          confirm(undefined)
        }}>确认{decision.verb}</button>
      </div>
    </Modal>}
  </aside>
}
