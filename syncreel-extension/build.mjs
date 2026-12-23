import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { copyFile, readFile } from 'node:fs/promises'

const json = async file => JSON.parse(await readFile(file, 'utf8'))
if ((await json('manifest.json')).version !== (await json('package.json')).version) {
  throw new Error('扩展版本与 manifest.json 不一致')
}
const common = { configFile: false, publicDir: false, envDir: false }
await build({ ...common, base: './', plugins: [react(), tailwind()],
  define: { 'import.meta.env.VITE_DEFAULT_SERVER': '""' } })
// A programmatically injected content script must be self-contained, with no
// runtime imports or page-visible resources. The worker is an ES module.
for (const name of ['worker', 'content']) {
  await build({ ...common, build: {
    emptyOutDir: false, lib: { entry: `src/${name}.ts`, name: 'SyncReel',
      formats: [name === 'worker' ? 'es' : 'iife'], fileName: () => `${name}.js` },
  } })
}
await copyFile('manifest.json', 'dist/manifest.json')
