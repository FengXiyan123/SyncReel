import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import type { BrowserContext } from '@playwright/test'

export const site = process.env.TEST_SITE ?? 'http://127.0.0.1:4173'
export const server = process.env.TEST_SERVER ?? 'http://127.0.0.1:8788/one/'
export const film = 'https://media.test/clip.mp4'

export function makeFilm(path: string, seconds = 480) {
  execFileSync(ffmpeg.path, [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=5',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', String(seconds),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-crf', '36',
    '-c:a', 'aac', '-movflags', '+faststart', path,
  ])
  return readFileSync(path)
}

export async function install(context: BrowserContext, video: Buffer, pattern = 'https://media.test/**') {
  await context.route(pattern, route => {
    const range = route.request().headers().range
    const start = Number(range?.match(/bytes=(\d+)-/)?.[1] ?? 0)
    const headers: Record<string, string> = { 'Accept-Ranges': 'bytes' }
    if (range) headers['Content-Range'] = `bytes ${start}-${video.length - 1}/${video.length}`
    return route.fulfill({ status: range ? 206 : 200, body: video.subarray(start), contentType: 'video/mp4', headers })
  })
}
