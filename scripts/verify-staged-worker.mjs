import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import client from '../apps/stage-desktop/memory-database/client.cjs'
import targets from '../apps/stage-desktop/memory-database/runtime-target.cjs'

function verifyLoadedModules(pid, root) {
  const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const command = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (Get-Process -Id ' +
    Number(pid) + ').Modules | ForEach-Object { $_.FileName }'
  const modules = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', command],
    { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)
  for (const name of ['lbugjs.node', 'libvector.lbug_extension', 'msvcp140.dll', 'vcruntime140.dll',
    'vcruntime140_1.dll', 'libssl-3-x64.dll', 'libcrypto-3-x64.dll']) {
    const file = modules.find(item => basename(item).toLowerCase() === name)
    assert(file &&
      file.toLowerCase().startsWith(root.toLowerCase() + '\\'), 'Expected app-local ' + name)
    console.log('Loaded', relative(root, file))
  }
}

async function addNote(worker, id, operationId, content) {
  const digest = createHash('sha256').update(content).digest('hex')
  await worker.request('applyNoteOperation', [{
    action: 'ADD', id, operationId, reason: 'Synthetic storage verification',
    meaning: { content, kind: 'fact', subject: 'profile-user', basis: 'direct', eventTime: null },
    sources: { evidence: [{ sessionId: 'synthetic', messageIndex: 0, digest }] },
    contextEvidence: [],
  }])
}

async function probe(root, dir, sample, phase) {
  const { id, operationId, content, embedding } = sample
  const request = { modelId: 'stage2-local-test', projectionVersion: 1, embedding }
  const inspectModules = phase === 'seed'
  const worker = client.startWorker({ node: targets.workerNode(root), entry: join(root, 'worker.cjs'),
    file: join(dir, 'note-v2.lbdb') })
  let verified = false
  try {
    const ready = await worker.ready
    assert.equal(ready.storage, '49')
    if (phase === 'seed') {
      await addNote(worker, id, operationId, content)
      await worker.request('putEmbedding', [{ ...request, noteId: id, noteVersion: 1, dimension: 1024,
        contentHash: createHash('sha256').update(content).digest('hex') }])
    }
    const { value } = await worker.request('searchEmbeddings', [request])
    assert.equal(value.mode, 'hnsw')
    assert.equal(value.hits.length, 1)
    assert.equal(value.hits[0].noteId, id)
    const note = (await worker.request('getNoteV2', [id])).value
    assert.equal(note.content, content)
    const receipt = (await worker.request('getOperationReceipt', [operationId])).value
    assert.ok(receipt)
    if (phase === 'seed') sample.state = { note, receipt, hits: value.hits }
    else assert.deepEqual({ note, receipt, hits: value.hits }, sample.state)
    if (inspectModules) verifyLoadedModules(worker.pid, root)
    console.log(phase, 'Worker ready (ms)', Math.round(ready.startupMs), 'mode', value.mode)
    if (phase === 'interrupt') {
      // Leave a committed write for WAL recovery, with no close or explicit checkpoint.
      sample.interrupted = { id: randomUUID(), operationId: randomUUID(), content: '中断前提交' }
      const extra = sample.interrupted
      await addNote(worker, extra.id, extra.operationId, extra.content)
      process.kill(worker.pid, 'SIGKILL')
      const exit = await worker.closed
      assert.notEqual(exit.code, 0)
      return
    }
    if (phase === 'recover') {
      const extra = sample.interrupted
      const restored = await worker.request('getNoteV2', [extra.id])
      assert.equal(restored.value.content, extra.content)
      assert.ok((await worker.request('getOperationReceipt', [extra.operationId])).value)
    }
    verified = true
  } finally {
    const exit = await worker.close()
    if (verified) assert.equal(exit.code, 0, 'Independent Worker must close cleanly')
  }
}

// Keep diagnostic databases outside the installation. A failed checkpoint must
// remain available for investigation without reopening an actual user profile.
export async function verifyStagedWorker(root, scratch) {
  for (const prefix of ['ascii-profile-', '阶段二 用户资料 ']) {
    const profile = realpathSync(mkdtempSync(join(scratch, prefix)))
    const dir = join(profile, 'memory-note-v2')
    mkdirSync(dir)
    const sample = { id: randomUUID(), operationId: randomUUID(), content: '合成记忆 sample',
      embedding: [1, ...Array(1023).fill(0)] }
    for (const phase of ['seed', 'reopen', 'interrupt', 'recover']) await probe(root, dir, sample, phase)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, scratch] = process.argv.slice(2)
  await verifyStagedWorker(realpathSync(root), realpathSync(scratch))
}
