import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareNative, run } from './prepare-desktop-native.mjs'
import { verifyStagedWorker } from './verify-staged-worker.mjs'
import { prepareWorker } from './prepare-memory-database.mjs'
import resources from '../apps/stage-desktop/desktop-resources.cjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const requireDesktop = createRequire(join(root, 'apps/stage-desktop/package.json'))
const requireWeb = createRequire(join(root, 'apps/stage-web/package.json'))
const params = process.argv.slice(2)
const installer = params[0] === '--installer'
if (installer) params[0] = join(root, 'artifacts/installer')
if (params.length !== 3) throw new Error('Expected ' + (installer ? '' : '<new install directory> ') + '<download cache> <VC redist directory>')
const [target, cache, crt] = params.map(value => resolve(value))
if (!installer && existsSync(target)) throw new Error('Choose a new destination: ' + target)
mkdirSync(dirname(target), { recursive: true })
const work = mkdtempSync(join(dirname(target), '.asryna-worker-'))
const pending = installer ? join(work, 'stage') : mkdtempSync(join(dirname(target), '.asryna-stage-'))
const worker = join(work, 'memory-database')
await prepareWorker(worker, cache, crt)
const { kernel, capture } = prepareNative()
const stageDistSource = join(work, 'stage-dist')
run(process.execPath, [join(dirname(requireWeb.resolve('vite/package.json')), 'bin/vite.js'), 'build', '--outDir', stageDistSource],
  { cwd: join(root, 'apps/stage-web') })
const dist = dirname(requireDesktop('electron'))
if (!installer) {
  resources.copyTreeSync(dist, pending, { disallowSymlinks: true })
  renameSync(join(pending, 'electron.exe'), join(pending, 'Asryna.exe'))
}
const { appDir, resourcesDir } = resources.stageProductionLayout({ targetDir: pending, stageDistSource, workerResourcesSource: worker,
  kernelSource: kernel, captureSource: capture })
const staged = join(resourcesDir, 'memory-database')
const manifest = {}
function inventory(directory, prefix = '') {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name)
    const relative = prefix + entry.name
    if (entry.isDirectory()) inventory(file, relative + '/')
    else if (entry.isFile()) manifest[relative] = createHash('sha256').update(readFileSync(file)).digest('hex')
    else throw new Error('Unexpected staged link: ' + file)
  }
}
inventory(worker)
for (const [name, pin] of Object.entries(manifest)) {
  if (createHash('sha256').update(readFileSync(join(staged, name))).digest('hex') !== pin)
    throw new Error('Incomplete staged Worker: ' + name)
}
writeFileSync(join(appDir, 'worker-integrity.json'), JSON.stringify(manifest, null, 2))
await verifyStagedWorker(staged, work)
if (installer) {
  const { buildInstaller } = await import('./build-installer.mjs')
  await buildInstaller(appDir, resourcesDir, target, dist)
} else renameSync(pending, target)
rmSync(work, { recursive: true, maxRetries: 3 })
console.log(target)

