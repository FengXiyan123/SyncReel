import { expect, test, type Page } from '@playwright/test'
import { film, install, makeFilm, server, site } from './fixtures.ts'

const position = (page: Page) => page.locator('video').evaluate(v => (v as HTMLVideoElement).currentTime)
const paused = (page: Page) => page.locator('video').evaluate(v => (v as HTMLVideoElement).paused)
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()

async function choose(page: Page, url: string) {
  await click(page, '选择服务器')
  await page.getByLabel('服务器地址').fill(url)
  await page.getByLabel('服务器名称').fill('我的放映室')
  await click(page, '测试连接')
  await expect(page.getByText('连接成功')).toBeVisible()
  await click(page, '使用此服务器')
}

test('拒绝旧邀请，取消陌生服务器时不联网', async ({ page }) => {
  await page.goto(site + '/#v=1')
  await expect(page.getByRole('alert')).toContainText('重新建房')
  await click(page, '返回首页')
  let requests = 0
  page.on('request', request => { if (request.url().startsWith(server)) requests++ })
  await click(page, '加入房间')
  await page.getByLabel('邀请链接').fill(`${site}/#v=2&server=${encodeURIComponent(server)}&roomId=${crypto.randomUUID()}&key=${'a'.repeat(64)}`)
  await click(page, '查看邀请')
  await expect(page.getByText(server, { exact: true })).toBeVisible()
  await click(page, '取消')
  expect(requests).toBe(0)
})

test('两个服务的子路径独立，退出再切服，房主刷新保留身份', async ({ page, context }, info) => {
  test.skip(!!process.env.TEST_SERVER)
  await install(context, makeFilm(info.outputPath('clip.mp4')))
  await page.goto(site)
  const sockets: string[] = []
  page.on('websocket', ws => sockets.push(ws.url()))
  for (const url of [server, 'http://127.0.0.1:8789/two/']) {
    await choose(page, url)
    await page.getByLabel('视频直链').fill(film)
    await click(page, '创建房间')
    await expect(page.getByText(/等待朋友加入/)).toBeVisible()
    await page.reload()
    await expect(page.getByText(/等待朋友加入/)).toBeVisible()
    await expect(page.getByText('复制邀请链接')).toBeVisible()
    expect(sockets.at(-1)).toBe(url.replace('http:', 'ws:') + 'ws')
    await click(page, '返回首页')
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0)
  }
})

async function drag(page: Page, fraction: number, beforeRelease?: () => Promise<void>) {
  const track = page.getByRole('slider', { name: '进度' })
  await expect(track).toBeEnabled()
  const box = (await track.boundingBox())!
  const x = box.x + 8 + (box.width - 16) * fraction
  await page.mouse.move(box.x + 10, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, box.y + box.height / 2, { steps: 12 })
  await beforeRelease?.()
  // A pixel on a phone can span several seconds. Set an exact final thumb
  // position while the pointer is still down, then let the real release commit.
  await track.evaluate((input: HTMLInputElement, fraction) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, String(Number(input.max) * fraction))
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, fraction)
  await page.mouse.up()
}

test('单人播放、错误恢复、后半段跳转与手机布局', async ({ page, context }, info) => {
  await install(context, makeFilm(info.outputPath('clip.mp4')))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(site)
  await expect(page.getByText('创建房间')).toBeInViewport()
  await context.route('https://broken.test/invalid.mp4', route => route.fulfill({ status: 404 }))
  await page.getByLabel('视频直链').fill('https://broken.test/invalid.mp4')
  await click(page, '单人播放')
  await expect(page.getByRole('alert')).toContainText('无法播放')
  await click(page, '更换视频')
  await page.getByLabel('视频直链').fill(`${film}?local=1`)
  await click(page, '加载新视频')
  await expect(page.locator('video')).toHaveAttribute('src', `${film}?local=1`, { timeout: 2000 })
  await click(page, '播放')
  await drag(page, 0.8)
  await expect.poll(() => position(page)).toBeGreaterThan(370)
  await expect.poll(() => paused(page)).toBe(false)
})

test('双人服务同步、迟到、暂停拖动、播放、刷新、退出', async ({ browser, page: a, context }, info) => {
  const long = !!process.env.LONG_RUN
  if (long) test.setTimeout(410000)
  const clip = makeFilm(info.outputPath('clip.mp4'))
  const other = await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: !!process.env.LOCAL_TLS })
  const b = await other.newPage()
  await install(context, clip)
  await install(other, clip)
  if (!long) await b.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play
    let first = true
    HTMLMediaElement.prototype.play = function () {
      if (first) {
        first = false
        return Promise.reject(new DOMException('User gesture required', 'NotAllowedError'))
      }
      return play.call(this)
    }
  })
  await a.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: (value: string) => { Object.assign(window, { copied: value }) },
    } })
  })
  await a.goto(site)
  await choose(a, server)
  await a.getByLabel('视频直链').fill(film)
  await click(a, '创建房间')
  await click(a, '复制邀请链接')
  const link = await a.evaluate(() => Reflect.get(window, 'copied'))
  if (!long) await drag(a, 30 / 480)
  await expect.poll(() => position(a), { timeout: 38000 }).toBeGreaterThan(29)
  await b.goto(link)
  await click(b, '确认加入')
  await expect(b.getByText(/已连接/)).toBeVisible({ timeout: 33000 })
  await expect.poll(() => position(b)).toBeGreaterThan(29)
  if (!long) {
    await expect(b.getByText('进入观影')).toBeVisible()
    expect(await paused(a)).toBe(false)
    await click(b, '进入观影')
    await expect.poll(() => paused(b)).toBe(false)
  }
  await expect(b.getByText('更换视频')).toHaveCount(0)
  await click(b, '暂停')
  for (const page of [a, b]) await expect.poll(() => paused(page)).toBe(true)
  await drag(b, 0.25, async () => { expect(await position(a)).toBeLessThan(100) })
  for (const page of [a, b]) {
    await expect.poll(async () => Math.abs(await position(page) - 120)).toBeLessThan(1)
    expect(await paused(page)).toBe(true)
  }
  await click(a, '播放')
  if (await b.getByText('进入观影').isVisible()) await click(b, '进入观影')
  for (const page of [a, b]) await expect.poll(() => paused(page)).toBe(false)
  await expect.poll(() => position(b), { timeout: long ? 316000 : 10000, intervals: [1000] })
    .toBeGreaterThan(long ? 420 : 122)
  expect(Math.abs(await position(a) - await position(b))).toBeLessThan(0.8)
  await b.reload()
  await expect(b.getByText(/已连接/)).toBeVisible()
  await expect.poll(() => position(b)).toBeGreaterThan(long ? 420 : 122)
  if (!long) {
    await click(b, '进入观影')
    await click(b, '静音')
    expect(await a.locator('video').evaluate(v => (v as HTMLVideoElement).muted)).toBe(false)
    await click(a, '更换视频')
    await a.getByLabel('视频直链').fill(`${film}/second.mp4`)
    await click(a, '加载新视频')
    await expect(b.locator('video')).toHaveAttribute('src', `${film}/second.mp4`)
    await expect.poll(() => paused(b)).toBe(true)
    await expect.poll(() => position(b)).toBe(0)
  }
  await click(a, '返回首页')
  await expect(b.getByText('复制邀请链接')).toBeVisible()
  await expect(b.getByText(/等待朋友加入/)).toBeVisible()
  await other.close()
})

test('五人观影、并发操作、权限、断线恢复、转交、撤销邀请与解散', async ({ browser, page: a, context }, info) => {
  test.setTimeout(90000)
  const clip = makeFilm(info.outputPath('group.mp4'))
  await install(context, clip)
  await a.goto(site)
  await choose(a, server)
  await a.getByLabel('视频直链').fill(film)
  await click(a, '创建房间')
  await expect(a.getByRole('heading', { name: '多人放映室' })).toBeVisible({ timeout: 4000 })
  await expect(a.getByRole('button', { name: '暂停', exact: true })).toBeEnabled()
  await click(a, '暂停')
  const initial = a.url()
  async function join(link: string) {
    const p = await browser.newPage({ ignoreHTTPSErrors: !!process.env.LOCAL_TLS, viewport: { width: 390, height: 844 } })
    await install(p.context(), clip)
    await p.goto(link)
    await click(p, '确认加入')
    return p
  }
  const b = await join(initial)
  const c = await join(initial)
  await expect(a.getByText(/已连接 · 3 \/ 5/)).toBeVisible()
  await click(b, '修改昵称')
  await b.getByLabel('我的昵称').fill('小林')
  await click(b, '保存昵称')
  await expect(c.getByText('小林', { exact: true })).toBeVisible()
  await expect(b.getByLabel('进度')).toBeEnabled()
  await expect(c.getByLabel('进度')).toBeEnabled()
  await Promise.all([drag(b, 0.25), drag(c, 0.5)])
  await expect.poll(async () => {
    const times = await Promise.all([a, b, c].map(position))
    return Math.min(...times) > 115 && Math.max(...times) - Math.min(...times) < 1
  }).toBe(true)
  await b.getByLabel('播放倍速').selectOption('1.5')
  await expect(a.getByLabel('播放倍速')).toHaveValue('1.5')
  await expect.poll(() => c.locator('video').evaluate(v => (v as HTMLVideoElement).playbackRate)).toBe(1.5)
  await a.getByLabel('仅房主控制').click()
  await expect(a.getByLabel('仅房主控制')).toBeChecked()
  await expect(b.getByLabel('播放倍速')).toBeDisabled()
  await expect(c.getByLabel('进度')).toBeDisabled()
  await a.getByLabel('严格等待').click()
  await expect(a.getByLabel('严格等待')).toBeChecked()
  await expect(b.getByText('严格等待', { exact: true })).toBeVisible()
  const d = await join(initial)
  const e = await join(initial)
  await expect(a.getByText(/已连接 · 5 \/ 5/)).toBeVisible()
  const group = [a, b, c, d, e]
  await expect(a.getByText('已就绪')).toHaveCount(5)
  for (const p of group) {
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  const start = await position(a)
  await click(a, '播放')
  await expect.poll(async () => {
    const times = await Promise.all(group.map(position))
    return Math.min(...times) > start + 2 && Math.max(...times) - Math.min(...times) < 0.8
  }).toBe(true)
  await click(a, '暂停')
  await expect.poll(async () => (await Promise.all(group.map(paused))).every(Boolean)).toBe(true)
  const f = await join(initial)
  await expect(f.getByRole('alert')).toContainText('房间已满')
  await b.reload()
  await expect(b.getByText(/已连接 · 5 \/ 5/)).toBeVisible()
  await expect(b.getByText('已就绪')).toHaveCount(5)
  await b.context().setOffline(true)
  await expect(b.getByText('已暂停，正在重连…')).toBeVisible({ timeout: 4000 })
  // A broken network may drop the TCP close; allow the server's heartbeat timeout.
  await expect(a.getByText('离线保留')).toBeVisible({ timeout: 41000 })
  await drag(a, 0.75)
  await b.context().setOffline(false)
  await expect.poll(() => position(b)).toBeCloseTo(360, 0)
  await expect(b.getByText(/已连接 · 5 \/ 5/)).toBeVisible()
  await click(a, '转交给小林')
  await click(a, '确认转交')
  await expect(b.getByText('复制邀请链接')).toBeVisible()
  await expect(a.getByText('复制邀请链接')).toHaveCount(0)
  await click(b, '更新邀请')
  await click(b, '确认更新')
  await expect.poll(() => b.url() !== initial).toBe(true)
  await click(e, '返回首页')
  const stale = await join(initial)
  await expect(stale.getByRole('alert')).toContainText('凭据无效')
  await click(b, '移除观众 4')
  await click(b, '确认移除')
  await expect(d.getByRole('alert')).toContainText('移出')
  await click(b, '解散房间')
  await click(b, '确认解散')
  for (const page of [a, b, c]) await expect(page.getByRole('alert')).toContainText('解散')
  for (const page of [b, c, d, e, f, stale]) await page.close()
})

test('严格等待、暂停优先和页面回到前台', async ({ browser, page: a, context }, info) => {
  const clip = makeFilm(info.outputPath('wait.mp4'))
  await install(context, clip)
  await a.goto(site)
  await choose(a, server)
  await a.getByLabel('视频直链').fill(film)
  await click(a, '创建房间')
  await expect(a.getByText('复制邀请链接')).toBeVisible()
  await a.getByLabel('严格等待').click()
  await expect(a.getByLabel('严格等待')).toBeChecked()
  const b = await browser.newPage({ ignoreHTTPSErrors: !!process.env.LOCAL_TLS })
  await install(b.context(), clip)
  await b.goto(a.url())
  await click(b, '确认加入')
  await expect.poll(() => paused(b)).toBe(false)
  await expect(a.getByText('已就绪')).toHaveCount(2)
  await b.locator('video').evaluate(video => {
    // Hold the simulated stall across real decoder events and remote seeks.
    const hold = (event: Event) => event.stopImmediatePropagation()
    const release = () => {
      video.removeEventListener('canplay', hold, true)
      video.removeEventListener('playing', hold, true)
    }
    video.addEventListener('canplay', hold, true)
    video.addEventListener('playing', hold, true)
    video.addEventListener('release-stall', release, { once: true })
    video.dispatchEvent(new Event('waiting'))
  })
  await expect(a.getByText('缓冲中')).toBeVisible()
  await expect(a.getByText('等待成员缓冲…')).toBeVisible({ timeout: 5000 })
  await expect.poll(() => paused(a)).toBe(true)
  await click(a, '暂停')
  await expect(b.getByRole('button', { name: '播放', exact: true })).toBeVisible()
  await b.locator('video').dispatchEvent('release-stall')
  await b.locator('video').dispatchEvent('canplay')
  await expect(a.getByText('已就绪')).toHaveCount(2)
  expect(await paused(a)).toBe(true)
  await click(a, '播放')
  await expect.poll(() => paused(b)).toBe(false)
  await b.locator('video').evaluate(v => (v as HTMLVideoElement).pause())
  await b.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await expect.poll(() => paused(b), { timeout: 3000 }).toBe(false)
  expect(await paused(a)).toBe(false)
  await b.close()
})
