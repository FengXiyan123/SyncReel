import { useEffect, useRef, useState } from 'react'
import { testServer } from '@syncreel/shared/client'
import { endpoint } from '@syncreel/shared/protocol'
import { defaults, listServers, type Server } from './servers'

type Props = { current?: Server; select: (value: Server) => void; authorize?: (address: string) => Promise<void> }
export function ServerForm({ current, select, authorize }: Props) {
  const [url, setUrl] = useState(current?.url ?? '')
  const [name, setName] = useState(current?.name ?? '')
  const [status, setStatus] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  function edit(value: string, label = '') {
    pending.current?.abort()
    setStatus('')
    setUrl(value)
    setName(label)
  }

  async function submit(test: boolean) {
    pending.current?.abort()
    const controller = pending.current = new AbortController()
    try {
      const address = endpoint(url.trim())
      if (!test) return select({ url: address, name: name.trim() || new URL(address).host })
      if (authorize) await authorize(address)
      if (controller.signal.aborted) return
      setStatus('正在测试…')
      await testServer(address, controller.signal)
      if (!controller.signal.aborted) setStatus('连接成功')
    } catch (e) {
      if (!controller.signal.aborted) setStatus(e instanceof Error ? e.message : '连接失败')
    }
  }

  const preset = defaults()
  const entries = [...preset, ...listServers().filter(s => !preset.some(d => d.url === s.url))]
  return <form className="grid gap-4" onSubmit={e => { e.preventDefault(); void submit(false) }}>
    {entries.length > 0 && <select aria-label="已保存的服务器" className="url-field"
      value={entries.some(s => s.url === url) ? url : ''}
      onChange={event => {
        const value = event.target.value
        edit(value, entries.find(s => s.url === value)?.name)
      }}>
      <option value="">添加服务器</option>
      {entries.map(s => <option key={s.url} value={s.url}>{s.name} · {s.url}</option>)}
    </select>}
    <label>服务器地址<input className="url-field mt-2" placeholder="https://watch.example.com/rooms/"
      value={url} onChange={e => edit(e.target.value)} /></label>
    <label>服务器名称<input className="url-field mt-2" maxLength={40} placeholder="可选，仅保存在本机"
      value={name} onChange={e => setName(e.target.value)} /></label>
    {status && <p role="status">{status}</p>}
    <div className="flex gap-3">
      <button type="button" className="secondary flex-1" onClick={() => void submit(true)}>测试连接</button>
      <button className="primary flex-1">使用此服务器</button>
    </div>
  </form>
}
