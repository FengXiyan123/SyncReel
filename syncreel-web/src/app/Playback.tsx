import { useState } from 'react'
import { FilmSlateIcon } from '@phosphor-icons/react'
import type { Session } from '@syncreel/shared/client'
import type { Snapshot } from '@syncreel/shared/timeline'
import type { Preferences } from '@syncreel/shared/danmaku'
import { Player } from '../player/Player'
import { Modal } from './Modal'
import { SourceForm } from './SourceForm'

type Props = { session: Session; state: Snapshot; canControl: boolean; offline: boolean; preferences: Preferences }

// Mounted per mediaId. Never put a private source in a room snapshot or queue action.
export function Playback({ session, state, canControl, offline, preferences }: Props) {
  const [localSource, setLocalSource] = useState<string>()
  const [editing, setEditing] = useState(false)
  const [attempt, setAttempt] = useState(0)

  function switchSource(url?: string) {
    // Release the previous player's buffering status while the replacement loads.
    session.report(state.mediaId, state.round, 'BLOCKED')
    setLocalSource(url === state.url ? undefined : url)
    setAttempt(n => n + 1)
    setEditing(false)
  }

  return <>
    <Player key={attempt} session={session} state={state} localSource={localSource}
      preferences={preferences}
      canControl={canControl} offline={offline} retry={() => setAttempt(n => n + 1)} />
    {(!session.host || localSource) && <div className="mb-2 flex flex-wrap items-center gap-x-4">
      {!session.host && <button className="example" disabled={offline} onClick={() => setEditing(true)}>
        <FilmSlateIcon size={18} />更换本机片源
      </button>}
      {localSource && <>
        <span className="text-sm text-slate-300">正在使用本机片源</span>
        <button className="quiet" disabled={offline} onClick={() => switchSource()}>恢复房间片源</button>
      </>}
    </div>}
    {editing && !session.host && !offline && <Modal title="更换本机片源" close={() => setEditing(false)}>
      <p className="mb-4 text-sm leading-6 text-slate-300">
        请确认是同一集、同一剪辑版本，片头和正片时间一致。新链接只在本机使用，换集后自动恢复房间片源。
      </p>
      <SourceForm mode="personal" onSubmit={switchSource} />
    </Modal>}
  </>
}
