import { z } from 'zod'

import { action, mediaUrl, rates, snapshot } from './timeline.ts'
import { batch, nickname, plainText } from './messages.ts'

export const version = 2
export const info = {
  service: 'SyncReel', minVersion: version, maxVersion: version,
  features: ['mp4', 'seek', 'resume', 'members', 'rate', 'strict', 'queue', 'mediaControls', 'chat', 'danmaku'], capacity: 5, ws: 'ws',
}

export function endpoint(value: string) {
  const invalid = new Error('请填写 HTTPS 服务器地址，可包含端口和子路径。')
  if (value.length > 2048 || !URL.canParse(value) || /[?#\\]/.test(value)) throw invalid
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password ||
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) throw invalid
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

const discovery = z.object({
  service: z.literal(info.service), minVersion: z.int(), maxVersion: z.int(),
  capacity: z.int().positive(), features: z.array(z.string()),
  ws: z.string().regex(/^[\w-]+(?:\/[\w-]+)*$/),
})

export function socketUrl(server: string, data: unknown) {
  const result = discovery.safeParse(data)
  if (!result.success) throw new Error('服务器信息无效，请检查 SyncReel 服务地址。')
  const { minVersion, maxVersion, features, ws } = result.data
  if (minVersion > version || maxVersion < version) throw new Error('服务器协议版本不兼容。')
  if (!features.includes('mp4')) throw new Error('服务器不支持 MP4 房间。')
  if (!features.includes('queue') || !features.includes('mediaControls')) throw new Error('请先将房间服务器升级至 v0.6 或更高版本。')
  if (!features.includes('chat') || !features.includes('danmaku')) throw new Error('请先将房间服务器升级至 v0.6.2 或更高版本。')
  const url = new URL(ws, endpoint(server))
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}

const id = z.uuid()
const key = z.string().regex(/^[a-f0-9]{64}$/)
const access = { roomId: id, key }
const invitation = z.strictObject({ server: z.string(), ...access })
export type Invitation = z.infer<typeof invitation>

export function inviteUrl(base: string, invite: Invitation) {
  const url = new URL(base)
  url.search = ''
  url.hash = new URLSearchParams({ v: String(version), ...invitation.parse(invite) }).toString()
  return url.href
}

export function parseInvite(text: string): Invitation {
  const params = new URLSearchParams(text.slice(text.indexOf('#') + 1))
  const { v, ...fields } = Object.fromEntries(params)
  if (v === '1') throw new Error('旧版直连邀请已停用，请让房主重新建房。')
  if (v && v !== String(version)) throw new Error('邀请协议版本不兼容。')
  const result = invitation.safeParse(fields)
  if (!text.includes('#') || !v || params.size !== 4 || !result.success) {
    throw new Error('邀请链接不完整，请向房主索取新链接。')
  }
  return { ...result.data, server: endpoint(result.data.server) }
}

const hello = {
  version: z.int(), client: z.enum(['web', 'extension']),
  capabilities: z.array(z.enum(['play', 'seek', 'rate'])).max(3),
  name: nickname.optional(),
  after: z.int().nonnegative().optional(),
}
const management = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('RENAME'), name: nickname }),
  z.strictObject({ type: z.literal('POLICY'), hostOnly: z.boolean().optional(), strict: z.boolean().optional() })
    .refine(change => change.hostOnly !== undefined || change.strict !== undefined),
  z.strictObject({ type: z.literal('TRANSFER'), memberId: id }),
  z.strictObject({ type: z.literal('KICK'), memberId: id }),
  z.strictObject({ type: z.literal('MUTE'), memberId: id, muted: z.boolean() }),
  z.strictObject({ type: z.literal('REVOKE') }),
  z.strictObject({ type: z.literal('CLOSE') }),
  z.strictObject({ type: z.literal('WAIT_MORE') }),
  z.strictObject({ type: z.literal('SKIP_WAIT') }),
])
export type Management = z.infer<typeof management>
const status = z.enum(['loading', 'ready', 'buffering', 'blocked', 'offline'])
export type Status = z.infer<typeof status>
const controls = z.strictObject({ seek: z.boolean(),
  rates: z.array(z.literal(rates)).max(rates.length).refine(values => values.includes(1)) })
export type Controls = z.infer<typeof controls>
const roster = z.object({
  controls,
  members: z.array(z.object({ id, name: nickname, host: z.boolean(), status, muted: z.boolean(),
    client: hello.client.optional() })).max(info.capacity),
  hostOnly: z.boolean(), strict: z.boolean(), waitExpired: z.boolean(),
})
export type Roster = z.infer<typeof roster>
const media = { sessionId: id, mediaId: id }
const operation = { ...media, opId: id }
const report = { ...media, round: z.int().positive() }
const queueAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ADD'), url: mediaUrl }),
  z.strictObject({ type: z.literal('REMOVE'), itemId: id, confirmCurrent: z.literal(true).optional() }),
  z.strictObject({ type: z.literal('MOVE'), itemId: id, targetId: id }),
  z.strictObject({ type: z.literal('SELECT'), itemId: id }),
  z.strictObject({ type: z.literal('REPLACE'), url: mediaUrl }),
  z.strictObject({ type: z.literal('CLEAR'), confirmed: z.literal(true) }),
  z.strictObject({ type: z.literal('AUTOPLAY'), enabled: z.boolean() }),
])
export type QueueAction = z.infer<typeof queueAction>
export const clientMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('CREATE'), ...hello, url: mediaUrl.optional() }),
  z.strictObject({ type: z.literal('QUEUE_OP'), ...operation, queueRevision: z.int().nonnegative(), action: queueAction }),
  z.strictObject({ type: z.literal('JOIN'), ...hello, ...access }),
  z.strictObject({ type: z.literal('RESUME'), ...hello, roomId: id, resumeKey: key }),
  z.strictObject({ type: z.literal('READY'), ...report, duration: z.number().positive(), controls: controls.optional() }),
  z.strictObject({ type: z.literal('BUFFERING'), ...report }),
  z.strictObject({ type: z.literal('BLOCKED'), ...report }),
  z.strictObject({ type: z.literal('MANAGE'), sessionId: id, opId: id, action: management }),
  z.strictObject({ type: z.literal('CHAT'), sessionId: id, opId: id, text: plainText }),
  z.strictObject({ type: z.literal('DANMAKU'), ...report, opId: id, text: plainText,
    itemId: id, positionSec: z.number().nonnegative() }),
  z.strictObject({ type: z.literal('ENDED'), ...report }),
  z.strictObject({ type: z.literal('INTENT'), ...operation, action }),
  z.strictObject({ type: z.literal('CHANGE'), ...operation, url: mediaUrl }),
  z.strictObject({ type: z.literal('PING'), sessionId: id, sequence: z.int().positive() }),
  z.strictObject({ type: z.literal('LEAVE'), successor: id.optional() }),
])
export type ClientMessage = z.infer<typeof clientMessage>
export type Hello = Extract<ClientMessage, { version: number }>

export const errors = {
  INVALID: '消息格式错误。', VERSION: '服务器协议版本不兼容。',
  EXPIRED: '房间不存在或服务已重启，请让房主重新建房。',
  DENIED: '邀请或恢复凭据无效。', FULL: '房间已满。',
  CLOSED: '房主已解散房间。', REPLACED: '当前席位已在其他页面恢复。',
  REMOVED: '你已被房主移出房间。', TARGET: '成员已离开或无法接任，请重新选择。',
  FORBIDDEN: '没有该操作的权限。', STALE: '影片或播放轮次已更新。',
  NOT_READY: '影片尚未就绪或时长不一致。', LIMIT: '请求过于频繁或服务器繁忙，请稍后重试。',
  CONFLICT: '播放队列已更新，请核对最新顺序后重试。',
  QUEUE_FULL: '队列已满或地址总长度超限，请先删除部分条目。',
  STORAGE: '房间数据保存失败，操作未生效，请稍后重试。',
  REJOIN: '席位已失效，请使用有效邀请重新加入。',
  MUTED: '你已被房主禁言。',
  SLOW_DOWN: '发送太快，请稍后再试（5 秒内最多 5 条）。',
}
export type ErrorCode = keyof typeof errors
const count = z.int().positive()
const serverTimeMs = z.number().nonnegative()
export const serverMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('WELCOME'), version: z.literal(version), roomId: id,
    memberId: id, host: z.boolean(), resumeKey: key, inviteKey: key.optional(),
    state: snapshot, serverTimeMs, count, roster, capabilities: hello.capabilities, history: batch.optional() }),
  z.object({ type: z.literal('MESSAGE'), sessionId: id, history: batch }),
  z.object({ type: z.literal('SNAPSHOT'), state: snapshot }),
  z.object({ type: z.literal('MEMBERS'), count, roster, inviteKey: key.optional() }),
  z.object({ type: z.literal('PONG'), sequence: z.int().positive(), sessionId: id, serverTimeMs }),
  z.object({ type: z.literal('REJECT'), code: z.enum(Object.keys(errors) as ErrorCode[]), fatal: z.boolean() }),
])
export type ServerMessage = z.infer<typeof serverMessage>
export type Welcome = Extract<ServerMessage, { type: 'WELCOME' }>
