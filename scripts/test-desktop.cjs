const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { assertPreparedWorkerSource, localWorkerResources } = require('../apps/stage-desktop/memory-database/client.cjs')
const { copyTreeSync } = require('../apps/stage-desktop/desktop-resources.cjs')

async function snapshotWorker(destination) {
  if (!fs.existsSync(localWorkerResources)) {
    throw new Error(`Prepared Memory Worker resources not found at ${localWorkerResources}. Prepare the Worker with scripts/prepare-memory-database.ps1 before running desktop tests.`)
  }
  fs.mkdirSync(path.dirname(localWorkerResources), { recursive: true })
  const lock = `${localWorkerResources}.update.lock`
  const deadline = Date.now() + 15_000
  let handle
  while (handle === undefined) {
    try { handle = fs.openSync(lock, 'wx') }
    catch (error) {
      if (error.code !== 'EEXIST' || Date.now() >= deadline) throw error
      await delay(50)
    }
  }
  try {
    assertPreparedWorkerSource(localWorkerResources)
    const entries = ['runtime', 'node_modules', 'adapter.cjs', 'protocol.cjs', 'worker.cjs', 'note-v1.cjs',
      'erasure.cjs', 'obsidian-mirror.cjs', 'package.json', 'package-lock.json']
    if (fs.existsSync(path.join(localWorkerResources, '.lbdb'))) entries.push('.lbdb')
    fs.mkdirSync(destination)
    for (const entry of entries) {
      copyTreeSync(path.join(localWorkerResources, entry), path.join(destination, entry), { disallowSymlinks: true })
    }
    assertPreparedWorkerSource(destination)
  } finally {
    fs.closeSync(handle)
    fs.unlinkSync(lock)
  }
}

function inventory(root) {
  const files = fs.readdirSync(root, { recursive: true, withFileTypes: true })
  return files.filter(file => file.isFile()).map(file => {
    const name = path.join(file.parentPath, file.name)
    const hash = require('node:crypto').createHash('sha256').update(fs.readFileSync(name)).digest('hex')
    return hash + ' ' + path.relative(root, name)
  }).sort()
}

async function main() {
  const production = process.env.ASRYNA_TEST_INSTALL && fs.realpathSync(process.env.ASRYNA_TEST_INSTALL)
  if (!production && process.platform === 'win32' && process.arch === 'x64') (await import('./prepare-desktop-native.mjs')).prepareCapture()
  const parent = fs.realpathSync(tmpdir())
  const validation = require('./validation.cjs')
  validation.prune()
  const output = validation.start()
  const run = fs.mkdtempSync(path.join(parent, 'aisling-desktop-test-'))
  try {
    const resources = path.join(run, 'memory-database')
    const before = production && inventory(production)
    if (production) {
      const root = production
      const source = path.join(root, 'resources/memory-database')
      const manifest = JSON.parse(fs.readFileSync(path.join(root, 'resources/app/worker-integrity.json'), 'utf8'))
      copyTreeSync(source, resources, { disallowSymlinks: true })
      for (const [file, pin] of Object.entries(manifest)) {
        const hash = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(resources, file))).digest('hex')
        if (hash !== pin) throw new Error('Production Worker mismatch: ' + file)
      }
      assertPreparedWorkerSource(resources)
      console.log('Using production resources from', root)
    } else {
      await snapshotWorker(resources)
    }
    const files = process.argv.slice(2)
    if (files.length === 0) files.push('apps/stage-desktop/*.test.cjs', 'scripts/*.test.cjs')
    // Electron fixtures use a fixed loopback origin. Separate history-only runs have no listener there.
    const args = ['--test', '--test-concurrency=1', '--test-reporter=spec', '--', ...files]
    const node = path.join(resources, 'runtime', 'node.exe')
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(AISLING_|ELECTRON_RUN_AS_NODE$)|API_KEY$/i.test(name)))
    env.ASRYNA_VALIDATION_RUN = path.basename(output)
    env.AISLING_MEMORY_DB_P0_TEST_RESOURCES = production ? path.join(production, 'resources/memory-database') : resources
    if (production) env.ASRYNA_TEST_NATIVE = path.join(production, 'resources/native')
    console.log(JSON.stringify({ node, args, resources }))
    const result = spawnSync(node, args, { cwd: path.resolve(__dirname, '..'), env, stdio: 'inherit' })
    if (!result.error && !result.signal) validation.finish(output)
    if (production) {
      require('node:assert/strict').deepEqual(inventory(production), before, 'Test modified the production directory')
      console.log('Unchanged production files:', before.length)
    }
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
    if (result.signal) console.error(`Desktop tests exited on ${result.signal}`)
  } finally {
    const resolved = fs.realpathSync(run)
    if (path.dirname(resolved) !== parent || !path.basename(resolved).startsWith('aisling-desktop-test-'))
      throw new Error(`Unexpected Desktop test directory: ${resolved}`)
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
