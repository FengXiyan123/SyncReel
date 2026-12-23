import { useRef, useState } from 'react'
import type { Session } from '@syncreel/shared/client'
import type { QueueAction, Welcome } from '@syncreel/shared/protocol'
import { mediaUrl, type Snapshot } from '@syncreel/shared/timeline'
import { Modal } from './Modal'

type Props = { session: Pick<Session, 'editQueue'>; welcome: Welcome; state: Snapshot; disabled: boolean }
type Decision = { action: QueueAction; expected: Snapshot; title: string }

export function QueuePanel({ session, welcome, state, disabled }: Props) {
  const { host, memberId } = welcome
  const { items, autoplay } = state.queue!
  const current = items.findIndex(i => i.itemId === state.itemId)
  const [url, setUrl] = useState('')
  const [error, setError] = useState(false)
  const [decision, confirm] = useState<Decision>()
  const drag = useRef<{ itemId: string; expected: Snapshot } | null>(null)
  const edit = (action: QueueAction, expected = state) => session.editQueue(action, expected)
  const select = (i: number) => edit({ type: 'SELECT', itemId: items[i].itemId })
  return <section className="room-panel">
    <div className="flex flex-wrap items-center gap-x-4">
      <h2 className="mr-auto font-semibold">播放队列 · {items.length}</h2>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-orange-300" checked={autoplay} disabled={disabled || !host}
          onChange={e => edit({ type: 'AUTOPLAY', enabled: e.target.checked })} />自动连播
      </label>
      {host && <>
        <button className="quiet" disabled={disabled || current <= 0} onClick={() => select(current - 1)}>上一条</button>
        <button className="quiet" disabled={disabled || !items[current + 1]} onClick={() => select(current + 1)}>下一条</button>
        <button className="quiet" disabled={disabled || !items.length} onClick={() => confirm({
          action: { type: 'CLEAR', confirmed: true }, expected: state, title: '清空队列并停止播放？',
        })}>清空</button>
      </>}
    </div>
    <form className="my-3 flex gap-2" onSubmit={e => {
      e.preventDefault()
      const parsed = mediaUrl.safeParse(url)
      if (!parsed.success) return setError(true)
      edit({ type: 'ADD', url: parsed.data })
      setUrl('')
    }}>
      <input className="url-field min-w-0 flex-1" aria-label="待播地址" autoComplete="off" placeholder="添加可分享的视频地址"
        value={url} onChange={e => { setUrl(e.target.value); setError(false) }} />
      <button className="secondary compact" disabled={disabled || !url.trim()}>加入队列</button>
    </form>
    {error && <p role="alert">请填写不含账号、查询参数或片段的 HTTPS 视频地址。</p>}
    <ol className="max-h-80 overflow-auto">
      {items.map(({ itemId, url, addedBy }, index) => {
        const active = current === index
        const canMove = host && !disabled
        const move = (target: number) => edit({ type: 'MOVE', itemId, targetId: items[target].itemId })
        return <li key={itemId} aria-current={active} draggable={canMove}
          className="flex flex-wrap items-center gap-x-3 py-1 text-sm aria-current:text-orange-300"
          onDragStart={e => {
            e.dataTransfer.setData('text/plain', itemId)
            drag.current = { itemId, expected: state }
          }}
          onDragOver={e => { if (canMove) e.preventDefault() }}
          onDragEnd={() => { drag.current = null }}
          onDrop={e => {
            e.preventDefault()
            const source = drag.current
            if (canMove && source && source.itemId !== itemId) {
              edit({ type: 'MOVE', itemId: source.itemId, targetId: itemId }, source.expected)
            }
          }}>
          <span className="truncate basis-36 grow" title={url}>{index + 1} · {active && '当前 · '}{url}</span>
          {host && <div className="flex gap-3">
            <button className="quiet" disabled={disabled || !index} onClick={() => move(index - 1)}>上移</button>
            <button className="quiet" disabled={disabled || !items[index + 1]} onClick={() => move(index + 1)}>下移</button>
            <button className="example" disabled={disabled} onClick={() => select(index)}>{active ? '重载' : '选片'}</button>
          </div>}
          {(host || (!active && addedBy === memberId)) && <button className="quiet" disabled={disabled}
            onClick={() => active ? confirm({
              title: items[index + 1] ? '删除当前视频并切到下一条？' : '删除当前视频并回到待选片？',
              expected: state, action: { type: 'REMOVE', itemId, confirmCurrent: true },
            }) : edit({ type: 'REMOVE', itemId })}>{host ? '删除' : '撤回'}</button>}
        </li>
      })}
    </ol>
    {host && decision && <Modal title={decision.title} close={() => confirm(undefined)}>
      <div className="flex justify-end gap-4">
        <button className="quiet" onClick={() => confirm(undefined)}>取消</button>
        <button className="primary compact" disabled={disabled} onClick={() => {
          edit(decision.action, decision.expected)
          confirm(undefined)
        }}>确认操作</button>
      </div>
    </Modal>}
  </section>
}
