import { expect, it } from 'vitest'
import { clientMessage, endpoint, inviteUrl, parseInvite, socketUrl, info } from '../src/protocol.ts'

const server = 'https://room.test:9443/a/b/'
const invite = { server, roomId: crypto.randomUUID(), key: 'a'.repeat(64) }

it('reduces platform links to a public video ID without forwarding query data', () => {
  const create = { type: 'CREATE', version: 2, client: 'web', capabilities: ['play', 'seek', 'rate'] }
  const url = 'https://www.youtube.com/watch?v=abcdefghijk&list=discard#t'
  expect(clientMessage.parse({ ...create, url })).toMatchObject({ url: 'https://youtu.be/abcdefghijk' })
  expect(clientMessage.safeParse({ ...create, url: url.replace('youtube.com', 'youtube.com.example.org') }).success).toBe(false)
})

it('advertises five seats and validates names and scoped commands', () => {
  expect(info.capacity).toBe(5)
  const request = { type: 'MANAGE', sessionId: crypto.randomUUID(), opId: crypto.randomUUID() }
  const rename = (name: string) => clientMessage.safeParse({ ...request, action: { type: 'RENAME', name } })
  expect(rename('林夕').success).toBe(true)
  for (const bad of ['   ', 'a'.repeat(21), 'hi\nthere']) expect(rename(bad).success).toBe(false)
  expect(clientMessage.safeParse({ ...request, action: { type: 'KICK' } }).success).toBe(false)
  expect(() => socketUrl(server, { ...info, features: ['mp4'] })).toThrow(/升级/)
})

it('keeps credentials in the fragment and preserves the service prefix', () => {
  const url = inviteUrl('https://web.test/app/?foo', invite)
  expect(url.split('#')[0]).toBe('https://web.test/app/')
  expect(parseInvite(url)).toEqual(invite)
  expect(parseInvite(new URL(url).hash)).toEqual(invite)
  expect(() => parseInvite('#v=1')).toThrow(/重新/)
  expect(() => parseInvite(url + '&key=foo')).toThrow()
  expect(endpoint(server.slice(0, -1))).toBe(server)
  expect(socketUrl(server, info)).toBe('wss://room.test:9443/a/b/ws')
  expect(socketUrl('http://localhost:8787/', info)).toBe('ws://localhost:8787/ws')
})

it('rejects unsafe endpoints, redirects and incompatible versions', () => {
  for (const base of ['http://remote.test', 'https://a@x.test', server + '?x', server + '#a', 'file:///']) {
    expect(() => endpoint(base)).toThrow()
  }
  for (const ws of ['//evil.test', '../ws', 'https://evil.test/ws', '/ws', 'ws?key=a', '\\\\evil.test']) {
    expect(() => socketUrl(server, { ...info, ws })).toThrow()
  }
  expect(() => socketUrl(server, { ...info, minVersion: 3 })).toThrow(/版本/)
  expect(() => socketUrl(server, { ...info, service: 'fake' })).toThrow()
})

it('validates explicit operations and rejects credentials in shared sources', () => {
  const create = { type: 'CREATE', version: 2, client: 'extension', capabilities: ['play', 'seek'] }
  expect(clientMessage.safeParse({ ...create, url: 'https://video.test/clip.mp4' }).success).toBe(true)
  for (const url of ['https://a.test/?token=secret', 'http://a.test/clip', 'https://a:b@x.test']) {
    expect(clientMessage.safeParse({ ...create, url }).success).toBe(false)
  }
  for (const input of [null, {}, { type: 'INTENT', action: { type: 'SEEK', value: -3 } },
    { ...create, url: 'https://a.test/', host: true }]) {
    expect(clientMessage.safeParse(input).success).toBe(false)
  }
})
