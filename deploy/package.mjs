import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const dir = resolve(`releases/v${version}`)
mkdirSync(dir, { recursive: true })

// Explicit file types and regular files only. Never recurse through a local config directory.
function files(root, pattern) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && pattern.test(entry.name))
    .map(entry => `${entry.parentPath}/${entry.name}`)
    .filter(path => !path.includes('/.'))
}
const common = ['.dockerignore', 'package.json', 'package-lock.json', 'deploy/README.md',
  'deploy/Dockerfile', 'deploy/compose.db.yaml', 'syncreel-web/package.json', 'syncreel-extension/package.json',
  'syncreel-shared/package.json', 'syncreel-server/package.json',
  ...files('syncreel-shared/src', /\.ts$/), ...files('syncreel-server/src', /\.(ts|sql)$/)]
function archive(name, extra) {
  execFileSync('tar', ['-czf', `${dir}/${name}.tar.gz`, ...common, ...extra], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  })
}
archive('syncreel-server-ip', ['deploy/.env.ip.example', 'deploy/compose.ip.yaml', 'deploy/Caddyfile.ip'])
archive(`syncreel-d${version.split('.')[1]}`, ['deploy/.env.example', 'deploy/compose.yaml', 'deploy/Caddyfile',
  'syncreel-web/index.html', 'syncreel-web/vite.config.ts', ...files('syncreel-web/src', /\.(tsx?|css|jpg)$/)])
function zip(root, name, entries) {
  const assets = files(`${root}/assets`, /\.(js|css|jpg)$/).map(path => path.slice(root.length + 1))
  execFileSync('zip', ['-X', '-FS', `${dir}/${name}.zip`, 'index.html', ...entries, ...assets], { cwd: root })
}
zip('syncreel-web/dist', 'syncreel-pages', [])
zip('syncreel-extension/dist', 'syncreel-extension', ['manifest.json', 'worker.js', 'content.js'])
