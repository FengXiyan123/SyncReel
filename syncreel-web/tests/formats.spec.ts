import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { expect, test } from '@playwright/test'
import { site } from './fixtures.ts'

const origin = 'https://fixtures.test/'
const cors = { 'Access-Control-Allow-Origin': '*' }
const types: Record<string, string> = { '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.m3u8': 'application/vnd.apple.mpegurl', '.mpd': 'application/dash+xml',
  '.ts': 'video/mp2t', '.m4s': 'video/iso.segment' }

function generate(dir: string, extension: string) {
  const output = 'movie.' + extension
  const codec = extension === 'webm' ? ['-c:v', 'libvpx', '-c:a', 'libopus'] :
    ['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac']
  const mux = extension === 'm3u8' ? ['-hls_time', '2', '-hls_playlist_type', 'vod'] :
    extension === 'mpd' ? ['-seg_duration', '2', '-f', 'dash'] : []
  execFileSync(ffmpeg.path, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '16', '-g', '24',
    ...codec, ...mux, output], { cwd: dir })
  return new Map(readdirSync(dir).map(file => [file, readFileSync(join(dir, file))]))
}

test('坏片源 · 区分访问权限、地址失效、直播和普通网页', async ({ page }) => {
  await page.route(origin + '**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/live.m3u8') return route.fulfill({ contentType: types['.m3u8'], headers: cors,
      body: '#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nchunk.ts\n' })
    if (path === '/page') return route.fulfill({ contentType: 'text/html', headers: cors, body: '<p>Page</p>' })
    if (path === '/protected.mpd') return route.fulfill({ contentType: types['.mpd'], headers: cors,
      body: '<MPD><Period><AdaptationSet><ContentProtection/></AdaptationSet></Period></MPD>' })
    return route.fulfill({ status: path === '/private' ? 403 : 404, headers: cors })
  })
  for (const [path, error] of [['private', '拒绝访问'], ['missing', '失效'], ['page', '网页地址'],
    ['live.m3u8', '直播'], ['protected.mpd', '受保护']]) {
    await page.goto(site)
    await page.getByLabel('视频直链').fill(origin + path)
    await page.getByRole('button', { name: '单人播放' }).click()
    await expect(page.getByRole('alert')).toContainText(error)
    await expect(page.getByRole('button', { name: '重试加载' })).toBeVisible()
  }
})

test('YouTube 接口模拟 · 嵌入地址、受限倍速、暂停和退出', async ({ page }) => {
  await page.route('https://www.youtube.com/embed/**', route => route.fulfill({ body: '' }))
  await page.route('https://www.youtube.com/iframe_api', route => route.fulfill({
    contentType: 'text/javascript', body: `
      window.YT = {
        PlayerState: { PLAYING: 1, PAUSED: 2, BUFFERING: 3, ENDED: 0 },
        Player: class {
          constructor(frame, { events }) {
            this.frame = frame; this.state = 2
            setTimeout(() => events.onReady(), 0)
          }
          getVideoData() { return { video_id: 'abcdefghijk' } }
          getDuration() { return 80 }
          getAvailablePlaybackRates() { return [1] }
          getPlaybackRate() { return 1 }
          getCurrentTime() { return 0 }
          getPlayerState() { return this.state }
          playVideo() { this.state = 1; this.frame.dataset.playing = 'yes' }
          pauseVideo() { this.state = 2; this.frame.dataset.playing = 'no' }
          seekTo() {}
          setVolume() {}
          unMute() {}
          destroy() { document.body.dataset.released = 'yes' }
        }
      }
      window.onYouTubeIframeAPIReady()
    `,
  }))
  await page.goto(site)
  await page.getByLabel('视频直链').fill('https://www.youtube.com/watch?v=abcdefghijk&list=unused')
  await page.getByRole('button', { name: '单人播放' }).click()
  const frame = page.locator('iframe')
  await expect(frame).toHaveAttribute('src', /\/embed\/abcdefghijk\?enablejsapi=1/)
  await expect(frame).toHaveAttribute('data-playing', 'yes')
  await expect(page.getByLabel('播放倍速')).toBeDisabled()
  await page.getByRole('button', { name: '暂停', exact: true }).click()
  await expect(frame).toHaveAttribute('data-playing', 'no')
  await page.getByRole('button', { name: '返回首页' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-released', 'yes')
})

for (const extension of ['mp4', 'webm', 'm3u8', 'mpd']) {
  test(`格式 ${extension} · 首帧、音频解码、双向定位、倍速与释放`, async ({ page }, info) => {
    const assets = generate(info.outputPath(), extension)
    await page.route(origin + '**', route => {
      const request = route.request()
      const name = new URL(request.url()).pathname.slice(1).replace(/^stream$/, `movie.${extension}`)
      const body = assets.get(name)
      if (!body) return route.fulfill({ status: 404 })
      const range = request.headers().range?.match(/bytes=(\d+)-(\d*)/)
      const start = Number(range?.[1] ?? 0)
      const end = Number(range?.[2] || body.length - 1)
      const headers: Record<string, string> = { 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes' }
      if (range) headers['Content-Range'] = `bytes ${start}-${end}/${body.length}`
      return route.fulfill({ headers, body: body.subarray(start, end + 1), status: range ? 206 : 200,
        contentType: types[extname(name)] })
    })
    await page.goto(site)
    await page.getByLabel('视频直链').fill(origin + 'stream')
    await page.getByRole('button', { name: '单人播放' }).click()
    const video = page.locator('video')
    const position = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
    await expect.poll(position).toBeGreaterThan(0.4)
    expect(await video.evaluate((v: HTMLVideoElement) => v.videoWidth > 0 && !v.muted &&
      Reflect.get(v, 'webkitAudioDecodedByteCount') > 0)).toBe(true)
    await page.locator('.player').press('Space')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
    await page.locator('.player').press('ArrowRight')
    await expect.poll(position).toBeGreaterThan(5)
    await page.locator('.player').press('ArrowLeft')
    await expect.poll(position).toBeLessThan(3)
    await page.getByLabel('播放倍速').selectOption('1.5')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(1.5)
    const previous = await video.elementHandle()
    await page.getByRole('button', { name: '更换视频' }).click()
    await page.getByLabel('视频直链').fill(origin + 'movie.' + extension)
    await page.getByRole('button', { name: '加载新视频' }).click()
    await expect(page.getByLabel('进度')).toBeEnabled()
    expect(await previous!.evaluate(v => !v.isConnected && !v.hasAttribute('src'))).toBe(true)
  })
}
