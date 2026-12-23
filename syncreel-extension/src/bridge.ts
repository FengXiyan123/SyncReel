import type { Session } from '@syncreel/shared/client'
import type { Entry } from '@syncreel/shared/messages'
import type { Management, QueueAction, Invitation } from '@syncreel/shared/protocol'
import type { Action, Snapshot } from '@syncreel/shared/timeline'
import type { Preferences } from '@syncreel/shared/danmaku'

export function permission(server: string) {
  const { protocol, hostname } = new URL(server)
  return { origins: [`${protocol}//${hostname}/*`] }
}

export type Candidate = { index: number; duration: number; width: number; height: number; exact: boolean }
export type PanelState = {
  server?: string
  view?: ReturnType<Session['getView']>
  preferences: Preferences
  candidates: Candidate[]
  bound?: number
  hint: string
  position: number
  scan: number
}
export type Command =
  | { type: 'create'; server: string; url?: string }
  | { type: 'join'; invite: Invitation }
  | { type: 'exit' }
  | { type: 'scan' | 'release'; mediaId: string }
  | { type: 'bind'; mediaId: string; scan: number; index: number }
  | { type: 'control'; mediaId: string; action: Action }
  | { type: 'post'; text: string; danmaku: boolean; mediaId: string }
  | { type: 'manage'; action: Management }
  | { type: 'queue'; action: QueueAction; expected: Snapshot }
  | { type: 'settings'; preferences: Preferences }

export type Playback = {
  type: 'sync'
  round: number
  phase: Snapshot['phase']
  position: number
  rate: number
  start: number
  offline: boolean
  immediate: boolean
}

// No session, credentials, queue, chat or signed media URLs cross this boundary.
export type ToPlayer =
  | { type: 'scan'; url: string }
  | { type: 'bind'; index: number }
  | { type: 'overlay'; cues: Entry[]; preferences: Preferences; itemId: string }
  | Playback
export type FromPlayer =
  | { type: 'list'; candidates: Candidate[] }
  | { type: 'unavailable'; reason: 'web' | 'changed' | 'failed' }
  | { type: 'ready'; duration: number; seek: boolean }
  | { type: 'waiting' | 'blocked' | 'ended'; round: number }
  | { type: 'intent'; action: Action; round: number }
