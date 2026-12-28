const path = require('node:path')

function workerTarget(platform = process.platform, arch = process.arch) {
  const id = platform + '-' + arch
  if (id !== 'win32-x64') throw new Error('Unverified Memory Worker target: ' + id)
  return { id, executable: 'node.exe', arch }
}

function workerNode(root) {
  return path.join(root, 'runtime', workerTarget().executable)
}

module.exports = { workerTarget, workerNode }
