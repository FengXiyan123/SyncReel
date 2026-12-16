import { endpoint } from '@syncreel/shared/protocol'

export type Server = { name: string; url: string }
const configured = import.meta.env.VITE_DEFAULT_SERVER ?? (import.meta.env.DEV ? 'http://127.0.0.1:8787/' : '/rooms/')

export function defaults(): Server[] {
  if (!configured) return []
  try {
    return [{ name: '默认服务器', url: endpoint(new URL(configured, location.href).href) }]
  } catch {
    return []
  }
}

export function listServers(): Server[] {
  try {
    const saved: Server[] = JSON.parse(localStorage.getItem('servers') ?? '[]')
    return saved.filter(item => typeof item.name === 'string' && endpoint(item.url) === item.url)
  } catch {
    return []
  }
}

export function remember(server: Server) {
  const others = listServers().filter(s => s.url !== server.url)
  try {
    localStorage.setItem('servers', JSON.stringify([server, ...others]))
  } catch {
    // Private browsing may only allow the current in-memory selection.
  }
}
