const fs = require('node:fs')
const path = require('node:path')

const artifacts = path.resolve(__dirname, '../artifacts')
const root = path.join(artifacts, 'validation')
const runName = /^run-[a-z0-9]{6}$/i

function directory(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  if (fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync(dir) !== dir)
    throw new Error('Unexpected validation directory: ' + dir)
}

function start() {
  directory(artifacts)
  directory(root)
  return fs.mkdtempSync(path.join(root, 'run-'))
}

function fixtureRoot(name) {
  if (!/^[a-z0-9][a-z0-9.-]*(?:\/tests)?$/i.test(name)) throw new Error('Invalid fixture name')
  const run = process.env.ASRYNA_VALIDATION_RUN
  // Direct fixture invocations retain their legacy guard paths.
  if (!run) return path.join(artifacts, name)
  if (!runName.test(run)) throw new Error('Invalid validation run')
  const dir = path.join(root, run)
  if (fs.realpathSync(dir) !== dir || fs.existsSync(path.join(dir, '.complete')))
    throw new Error('Inactive validation run')
  return path.join(dir, name)
}

// Only explicitly completed, link-free jobs participate. A rename claims a
// whole job so simultaneous sweeps cannot both remove its contents.
function prune({ preview = false, now = Date.now(), limit = 5 * 1024 ** 3, base = root } = {}) {
  if (!fs.existsSync(base)) return []
  if (fs.realpathSync(base) !== base || fs.lstatSync(base).isSymbolicLink())
    throw new Error('Unsafe validation root')
  const jobs = []
  for (const item of fs.readdirSync(base, { withFileTypes: true })) {
    if (!item.isDirectory() || !runName.test(item.name)) continue
    const dir = path.join(base, item.name)
    try {
      const marker = fs.lstatSync(path.join(dir, '.complete'), { throwIfNoEntry: false })
      if (!marker?.isFile() || fs.existsSync(path.join(dir, '.keep'))) continue
      let bytes = 0
      const pending = [dir]
      while (pending.length) {
        const file = pending.pop()
        const stat = fs.lstatSync(file)
        if (stat.isSymbolicLink()) { bytes = -1; break }
        if (stat.isDirectory()) {
          for (const entry of fs.readdirSync(file)) pending.push(path.join(file, entry))
        } else bytes += stat.size
      }
      if (bytes >= 0) jobs.push({ dir, bytes, time: marker.mtimeMs })
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  let total = jobs.reduce((sum, job) => sum + job.bytes, 0)
  const selected = []
  for (const { dir, bytes, time } of jobs.sort((a, b) => a.time - b.time)) {
    if (now - time <= 7 * 86400000 && total <= limit) break
    if (!preview) {
      if (fs.existsSync(path.join(dir, '.keep'))) continue
      const claimed = dir + '.removing'
      try { fs.renameSync(dir, claimed) }
      catch (error) { if (error.code === 'ENOENT') continue; throw error }
      fs.rmSync(claimed, { recursive: true, maxRetries: 3 })
    }
    selected.push({ dir, bytes })
    total -= bytes
  }
  return selected
}

function finish(dir) {
  if (path.dirname(dir) !== root || !runName.test(path.basename(dir)) || fs.realpathSync(dir) !== dir)
    throw new Error('Invalid validation output')
  fs.writeFileSync(path.join(dir, '.complete'), '', { flag: 'wx' })
  prune()
}

module.exports = { start, finish, fixtureRoot, prune }
if (require.main === module) {
  const preview = process.argv[2] !== '--apply'
  console.log(preview ? 'Would remove' : 'Removed', prune({ preview }))
}
