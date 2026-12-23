import { resolve } from 'node:path'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import type { Duplex } from 'node:stream'
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test'
import { createService } from '../../syncreel-server/src/service.ts'
import { film, install, makeFilm } from '../../syncreel-web/tests/fixtures.ts'

const site = 'http://127.0.0.1:4175'
const id = 'fgmmapdjghhfaklmkohogiacbidahfdh'
let path: string
const contexts: BrowserContext[] = []
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const click = (page: Page, name: string) => button(page, name).click({ timeout: 8000 })
const position = (page: Page) => page.locator('video').last().evaluate(video => (video as HTMLVideoElement).currentTime)
const paused = (page: Page) => page.locator('video').last().evaluate(video => (video as HTMLVideoElement).paused)

test.beforeAll(async () => {
  // Headless Chromium cannot click its native optional-permission prompt.
  // Pre-grant only the loopback API in a temporary copy; site access still
  // requires the real toolbar action and activeTab, just like the release.
  path = await mkdtemp(resolve(tmpdir(), 'syncreel-extension-'))
  await cp(resolve('dist'), path, { recursive: true })
  const file = resolve(path, 'manifest.json')
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  expect(manifest.host_permissions).toBeUndefined()
  await writeFile(file, JSON.stringify({ ...manifest, host_permissions: ['http://127.0.0.1/*'] }))
})
test.afterAll(async () => { if (path) await rm(path, { recursive: true, force: true }) })

test.afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.close()))
})

async function trigger(page: Page) {
  const context = page.context()
  const api = await context.browser()!.newBrowserCDPSession()
  try {
    const targets = await api.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const target = targets.targetInfos.find(t => t.url === page.url())!
    await api.send('Extensions.triggerAction', { id, targetId: target.targetId })
  } finally { await api.detach() }
}

async function openPanel(page: Page) {
  const opened = page.context().waitForEvent('page', { timeout: 8000 })
  await trigger(page)
  const panel = await opened
  await expect(panel.locator('main')).toBeVisible()
  return panel
}

async function extension(clip: Buffer, profile = '') {
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', args: [
    `--disable-extensions-except=${path}`, `--load-extension=${path}`, '--enable-unsafe-extension-debugging',
  ] })
  contexts.push(context)
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  await expect.poll(() => worker.evaluate(() => chrome.action.onClicked.hasListeners())).toBe(true)
  await install(context, clip)
  const video = context.pages()[0]
  await context.route('https://player.test/**', route => route.fulfill({ contentType: 'text/html',
    body: `<!doctype html><video controls src="${film}" width="200"></video>
      <video controls src="${film}" width="480"></video>` }))
  await video.goto('https://player.test/sample')
  await expect.poll(() => video.locator('video').last().evaluate(v => (v as HTMLVideoElement).readyState)).toBeGreaterThan(1)
  const panel = await openPanel(video)
  expect(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  return { panel, video, context, worker }
}

async function create(page: Page, server: string) {
  await click(page, '选择服务器')
  await page.getByLabel('服务器地址').fill(server)
  await click(page, '测试连接')
  await expect(page.getByText('连接成功')).toBeVisible()
  await click(page, '使用此服务器')
  await page.getByLabel('视频直链').fill(film)
  await click(page, '创建房间')
}

async function join(panel: Page, link: string) {
  await panel.getByLabel('邀请链接').fill(link)
  await click(panel, '查看邀请')
  await click(panel, '确认加入')
  await expect(panel.getByText(/2 \/ 5 在线/)).toBeVisible()
}

async function bind(panel: Page) {
  await click(panel, '连接当前播放器')
  await expect(button(panel, '确认同版并连接')).toHaveCount(2)
  await button(panel, '确认同版并连接').last().click()
  await expect(button(panel, '断开视频 2')).toBeVisible()
}

async function invite(panel: Page) {
  await click(panel, '邀请朋友')
  await panel.getByLabel('网页首页').fill(site)
  await panel.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: {
    writeText: (link: string) => { Reflect.set(window, 'copied', link) },
  } }))
  await click(panel, '复制邀请链接')
  await expect(panel.getByText('已复制')).toBeVisible()
  return panel.evaluate<string>(() => Reflect.get(window, 'copied'))
}

for (const server of ['http://127.0.0.1:8791/one/', 'http://127.0.0.1:8792/two/']) {
test(`网页建房，扩展选择第二个播放器并双向控制 ${server}`, async ({ page, context }, info) => {
  const clip = makeFilm(info.outputPath('film.mp4'))
  await install(context, clip)
  const { panel, video } = await extension(clip)
  await page.goto(site)
  await create(page, server)
  await click(page, '暂停')
  await join(panel, page.url())
  await bind(panel)
  await expect(button(panel, '播放')).toBeEnabled()
  await click(panel, '播放')
  await expect.poll(() => paused(page)).toBe(false)
  await expect.poll(() => position(video)).toBeGreaterThan(0.3)
  expect(await video.locator('video').first().evaluate(v => (v as HTMLVideoElement).paused)).toBe(true)
  await click(page, '暂停')
  await expect.poll(() => paused(video)).toBe(true)
  await video.locator('video').last().press('Space')
  await expect.poll(() => paused(page)).toBe(false)
  await panel.getByLabel('播放倍速').selectOption('1.5')
  await expect(page.getByLabel('播放倍速')).toHaveValue('1.5')
  await panel.close()
  await click(page, '暂停')
  await expect.poll(() => paused(video)).toBe(true)
  await page.getByLabel('进度').press('ArrowRight')
  const reopened = await openPanel(video)
  await expect(button(reopened, '断开视频 2')).toBeVisible()
  await video.reload()
  await expect(button(reopened, '断开视频 2')).toHaveCount(0)
  await expect(page.getByText('播放受阻')).toBeVisible()
})

test(`扩展建房，网页加入，聊天、弹幕与换集 ${server}`, async ({ page, context }, info) => {
  const clip = makeFilm(info.outputPath('film.mp4'))
  await install(context, clip)
  const { panel, video } = await extension(clip)
  await create(panel, server)
  await bind(panel)
  await click(panel, '暂停')
  await expect(button(panel, '播放')).toBeEnabled()
  await page.goto(await invite(panel))
  await click(page, '确认加入')
  await expect(page.getByLabel('进度')).toBeEnabled()
  await panel.getByLabel('消息内容').fill('一起看')
  await click(panel, '发送')
  await expect(page.getByRole('log').getByText('一起看')).toHaveCount(1)
  await click(page, '弹幕')
  await page.getByLabel('消息内容').fill('这里')
  await click(page, '发送')
  await expect(panel.getByRole('log').getByText('这里')).toHaveCount(1)
  await expect.poll(() => video.evaluate(() => Array.from(document.querySelectorAll('html > div'))
    .some(node => (node as HTMLElement).style.pointerEvents === 'none'))).toBe(true)
  await click(panel, '队列')
  await panel.getByLabel('待播地址').fill(film)
  await click(panel, '加入队列')
  await click(panel, '下一条')
  await expect(page.locator('ol li').last()).toContainText('当前')
  await expect(button(panel, '断开视频 2')).toHaveCount(0)
  await expect(panel.getByText(/已切换影片/)).toBeVisible()
  await bind(panel)
  await click(panel, '播放')
  await expect.poll(() => paused(page)).toBe(false)
})

test(`双扩展独立观影、成员权限与定位 ${server}`, async () => {
  const clip = makeFilm(test.info().outputPath('film.mp4'))
  const a = await extension(clip)
  const b = await extension(clip)
  await create(a.panel, server)
  await bind(a.panel)
  await click(a.panel, '暂停')
  await join(b.panel, await invite(a.panel))
  await bind(b.panel)
  await expect(b.panel.getByLabel('进度')).toBeEnabled()
  await b.panel.getByLabel('进度').press('End')
  await expect.poll(() => position(a.video)).toBeGreaterThan(450)
  await b.panel.getByLabel('进度').press('Home')
  await expect.poll(() => position(a.video)).toBeLessThan(1)
  await click(a.panel, '成员')
  await a.panel.getByLabel('仅房主控制').click()
  await expect(a.panel.getByLabel('仅房主控制')).toBeChecked()
  await expect(b.panel.getByLabel('进度')).toBeDisabled()
  await click(a.panel, '播放')
  await expect.poll(() => position(b.video)).toBeGreaterThan(0.2)
  await b.panel.reload()
  await expect(button(b.panel, '断开视频 2')).toBeVisible()
  await click(a.panel, '解散房间')
  await click(a.panel, '确认解散')
  await expect(b.panel.getByRole('alert')).toContainText('解散')
})
}

test('连接中断与后台重启恢复同一席位，浏览器重启不保留席位', async () => {
  const clip = makeFilm(test.info().outputPath('film.mp4'))
  const profile = await mkdtemp(resolve(tmpdir(), 'syncreel-profile-'))
  const service = createService({ basePath: '/', origins: [`chrome-extension://${id}`] })
  const connections: Duplex[] = []
  service.on('upgrade', (_request, socket) => connections.push(socket))
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  try {
    const address = service.address()
    if (!address || typeof address === 'string') throw new Error('端口不可用')
    const { video, panel, context } = await extension(clip, profile)
    await create(panel, `http://127.0.0.1:${address.port}/`)
    await bind(panel)
    await click(panel, '暂停')
    await expect(button(panel, '播放')).toBeEnabled()
    const before = connections.length
    connections.at(-1)!.destroy()
    await expect.poll(() => connections.length).toBeGreaterThan(before)
    await expect(button(panel, '播放')).toBeEnabled()
    await expect(panel.getByText(/1 \/ 5 在线 · 房主/)).toBeVisible()
    await panel.close()
    const connected = connections.length
    const api = await context.newCDPSession(video)
    let versionId = ''
    let stopped = false
    api.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      for (const version of versions) {
        if (version.scriptURL !== `chrome-extension://${id}/worker.js`) continue
        versionId = version.versionId
        if (version.runningStatus === 'stopped') stopped = true
      }
    })
    await api.send('ServiceWorker.enable')
    await expect.poll(() => versionId).not.toBe('')
    await api.send('ServiceWorker.stopWorker', { versionId })
    await expect.poll(() => stopped).toBe(true)
    const resumed = await openPanel(video)
    await expect.poll(() => connections.length).toBeGreaterThan(connected)
    await expect(resumed.getByText(/1 \/ 5 在线 · 房主/)).toBeVisible()
    await expect(button(resumed, '断开视频 2')).toHaveCount(0)
    await bind(resumed)
    await context.close()
    const fresh = await extension(clip, profile)
    await expect(button(fresh.panel, '创建房间')).toBeVisible()
    expect(await fresh.worker.evaluate(async () => !!(await chrome.storage.session.get('seat')).seat)).toBe(false)
    await fresh.context.close()
  } finally {
    for (const socket of connections) socket.destroy()
    service.close()
    await Promise.all(contexts.splice(0).map(c => c.close()))
    await rm(profile, { recursive: true, force: true })
  }
})

test('切换目标只控制新标签页；取消邀请不联网，禁止绑定网页放映室', async () => {
  const { panel, video, context } = await extension(makeFilm(test.info().outputPath('film.mp4')))
  let contacted = false
  context.on('request', req => { if (req.url().startsWith('http://127.0.0.1:8792/')) contacted = true })
  await panel.getByLabel('邀请链接').fill(`#v=2&server=${encodeURIComponent('http://127.0.0.1:8792/two/')}&roomId=${crypto.randomUUID()}&key=${'1'.repeat(64)}`)
  await click(panel, '查看邀请')
  await click(panel, '取消')
  expect(contacted).toBe(false)
  await create(panel, 'http://127.0.0.1:8791/one/')
  await bind(panel)
  await click(panel, '暂停')
  await expect.poll(() => paused(video)).toBe(true)
  const other = await context.newPage()
  await other.goto('https://player.test/second')
  await trigger(other)
  await bind(panel)
  await click(panel, '播放')
  await expect.poll(() => position(other)).toBeGreaterThan(0.3)
  expect(await paused(video)).toBe(true)
  await other.evaluate(() => document.body.setAttribute('data-syncreel-player', ''))
  await click(panel, '连接当前播放器')
  await expect(panel.getByText(/当前是 SyncReel 网页/)).toBeVisible()
  await expect(button(panel, '断开视频 2')).toHaveCount(0)
})
