import { useState } from 'react'
import { FilmStripIcon, LinkIcon, PlayIcon, UsersIcon } from '@phosphor-icons/react'
import { localUrl, mediaUrl } from '@syncreel/shared/timeline'

const example = 'https://media.w3.org/2010/05/bunny/trailer.mp4'

type Props = {
  onSubmit: (url: string, solo: boolean) => void
  mode?: 'home' | 'solo' | 'room' | 'personal'
}

export function SourceForm({ onSubmit, mode = 'home' }: Props) {
  const replace = mode !== 'home'
  const personal = mode === 'personal'
  const local = mode === 'solo' || personal
  const [url, setUrl] = useState('')
  const [error, setError] = useState(false)
  function submit(solo: boolean) {
    if (!url.trim() && !solo && !replace) return onSubmit('', false)
    const parsed = (solo || local ? localUrl : mediaUrl).safeParse(url)
    if (parsed.success) onSubmit(parsed.data, solo)
    else setError(true)
  }
  return (
    <form noValidate onSubmit={event => { event.preventDefault(); submit(false) }}>
      <div className="mb-3 flex items-center justify-between text-sm">
        <label htmlFor="url" className="font-semibold">视频直链</label>
        {!personal && <button type="button" className="example" onClick={() => { setUrl(example); setError(false) }}>
          <FilmStripIcon size={17} />使用示例视频
        </button>}
      </div>
      <div className="url-field">
        <LinkIcon size={21} />
        <input id="url" type="url" autoComplete="off" spellCheck={false} value={url}
          placeholder="HTTPS 视频、HLS、DASH 或 YouTube" aria-invalid={error}
          onChange={event => { setUrl(event.target.value); setError(false) }} />
      </div>
      {!replace && <p className="mt-2 text-sm text-slate-300">也可以留空创建房间，和朋友一起选片。</p>}
      {error && <p role="alert" className="mt-2 text-sm text-orange-200">{local
        ? '请填写有效的 HTTPS 视频地址，不含账号、密码或时间片段。'
        : '请填写可分享的 HTTPS 视频直链，不含账号、查询参数或片段。'}</p>}
      <div className="mt-5 flex gap-3">
        <button className="primary flex-1" type="submit">
          {personal ? '确认同版并换源' : replace ? '加载新视频' : <><UsersIcon weight="bold" />创建房间</>}
        </button>
        {!replace && <button className="secondary flex-1" type="button" onClick={() => submit(true)}>
          <PlayIcon weight="fill" size={18} />单人播放
        </button>}
      </div>
    </form>
  )
}
