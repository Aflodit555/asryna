import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, existsSync, renameSync, openSync, closeSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from './prepare-desktop-native.mjs'
import targets from '../apps/stage-desktop/memory-database/runtime-target.cjs'

const source = fileURLToPath(new URL('../apps/stage-desktop/memory-database/', import.meta.url))
const hex = (file, algorithm = 'sha256', encoding = 'hex') =>
  createHash(algorithm).update(readFileSync(file)).digest(encoding)
const zip = 'node-v24.12.0-win-x64.zip'
const vec = 'libvector.lbug_extension'
const sslPins = {
  'libssl-3-x64.dll': 'ec9442c92841cf16e1b880a1729bb8faad14f22b3c177e0bd433c565831a59d1',
  'libcrypto-3-x64.dll': 'bff8bdddaafcc5c8ea1fde37034b7a25195e33c9ec9f6d546e7d45196d5250ed',
}
const crtPins = {
  'msvcp140.dll': '7c26614e1d733892c2deac7e245ce115504b1d80592dd0a01b08e3e5a55f89ca',
  'vcruntime140_1.dll': 'a7146c08f89fe5b04541ab507cdb59ff7b44534d4ba3c668a426c6450a03434e',
  'vcruntime140.dll': 'd1f4225df2cd877dbf130d5668a021dce3f94118455ff5ec952061c30afc9ce7',
}

function check(file, pin, algorithm = 'sha256', encoding = 'hex') {
  if (!lstatSync(file).isFile() || hex(file, algorithm, encoding) !== pin) throw new Error('Invalid build input: ' + file)
}

async function input(cache, name, url, pin, algorithm = 'sha256', encoding = 'hex') {
  const file = join(cache, name)
  if (!existsSync(file)) {
    const pending = file + '.' + randomUUID()
    const response = await fetch(url, { signal: AbortSignal.timeout(120000) })
    if (!response.ok) throw new Error(url + ': ' + response.status)
    writeFileSync(pending, Buffer.from(await response.arrayBuffer()), { flag: 'wx' })
    check(pending, pin, algorithm, encoding)
    renameSync(pending, file)
  }
  check(file, pin, algorithm, encoding)
  return file
}

function verifySignature(file) {
  run(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; if ((Get-AuthenticodeSignature -LiteralPath $env:ASRYNA_BINARY).Status -ne 'Valid') {exit 1}"],
    { env: { ...process.env, PSModulePath: join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'), ASRYNA_BINARY: file } })
}

function prepareUtf8Node(node, scratch) {
  // Preserve the official manifest and original signature verification. Only the
  // internal derivative is unsigned. Verify the complete output, including PE headers.
  verifySignature(node)
  const sdk = process.env.ASRYNA_WINDOWS_SDK_BIN ||
    join(process.env['ProgramFiles(x86)'], 'Windows Kits/10/bin/10.0.26100.0/x64')
  const mt = join(sdk, 'mt.exe')
  const sign = join(sdk, 'signtool.exe')
  check(mt, 'fb1ab75294b78619bd6ac8cadf30cb95befbc7324703cbe2654ef800ddd2bf4d')
  check(sign, 'e7b517a6a2828af2d1fba3da60ae1e322a95141bfae192622725329630caa2b3')
  const original = join(scratch, 'node.manifest')
  run(mt, ['-inputresource:' + node + ';#1', '-out:' + original])
  run(sign, ['remove', '/s', node])
  run(mt, ['-manifest', original, fileURLToPath(new URL('./worker-utf8.manifest', import.meta.url)),
    '-outputresource:' + node + ';#1'])
  check(node, 'b259ec695b9dad597ab06a8d83b416edf43904ac75808cbd0caa58f4cfa89fe6')
}

export async function prepareWorker(out, cache, crtDir) {
  targets.workerTarget()
  mkdirSync(cache, { recursive: true })
  mkdirSync(out)
  const runtime = join(out, 'runtime')
  const core = join(out, 'node_modules/@ladybugdb/core')
  mkdirSync(runtime)
  mkdirSync(core, { recursive: true })
  function extract(archive, member, dest) {
    const fd = openSync(dest, 'wx')
    try { run(join(process.env.SystemRoot, 'System32/tar.exe'), ['-xOf', archive, member], { stdio: ['ignore', fd, 'inherit'] }) }
    finally { closeSync(fd) }
  }

  const archive = await input(cache, zip, 'https://nodejs.org/dist/v24.12.0/' + zip,
    '9c125f61ae947b52e779095830f9cac267846a043ef7192183c84016aaad2812')
  for (const file of ['node.exe', 'LICENSE']) extract(archive, 'node-v24.12.0-win-x64/' + file, join(runtime, file))
  check(join(runtime, 'node.exe'), '2ffe3acc0458fdde999f50d11809bbe7c9b7ef204dcf17094e325d26ace101d8')
  prepareUtf8Node(join(runtime, 'node.exe'), mkdtempSync(join(dirname(out), '.asryna-manifest-')))
  const lock = JSON.parse(readFileSync(join(source, 'package-lock.json'), 'utf8'))
  for (const name of ['core', 'core-win32-x64']) {
    const pkg = lock.packages['node_modules/@ladybugdb/' + name]
    if (pkg.version !== '0.22.1' || !pkg.integrity.startsWith('sha512-')) throw new Error('Unexpected LadybugDB lock')
    const tgz = await input(cache, name + '.tgz', pkg.resolved, pkg.integrity.slice(7), 'sha512', 'base64')
    const files = name === 'core-win32-x64' ? ['lbugjs.node'] :
      ['LICENSE', 'package.json', 'index.js', 'index.mjs', 'database.js', 'connection.js', 'query_result.js', 'prepared_statement.js', 'lbug_native.js']
    for (const file of files) extract(tgz, 'package/' + file, join(core, file))
  }
  check(join(core, 'lbugjs.node'), '2bd7b8487b1bdb20aa334718682724567bdfed5e2dd17592d4ac349c3d1b5e1c')
  const minGitPin = '7a54f240a6ad0d7f2f846d58ece48314209f51377b619bd58a6b3ccfa85ecf81'
  const minGit = await input(cache, 'MinGit.vsix',
    'https://download.visualstudio.microsoft.com/download/pr/5f8fff61-5f1b-40b9-bafb-1fa1d9803960/' +
    minGitPin + '/Microsoft.VisualStudio.TeamExplorer.MinGit.vsix', minGitPin)
  for (const [file, pin] of Object.entries(sslPins)) {
    const dest = join(runtime, file)
    extract(minGit, 'mingw64/bin/' + file, dest)
    check(dest, pin)
    verifySignature(dest)
  }
  const license = join(runtime, 'OpenSSL-Apache-2.0.txt')
  extract(minGit, 'mingw64/share/licenses/openssl/LICENSE', license)
  check(license, '7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a')
  // Node loads lbugjs.node with an altered DLL search path. Its CRT must be adjacent to the addon.
  for (const [file, pin] of Object.entries(crtPins)) {
    const dest = join(core, file)
    check(join(crtDir, file), pin)
    copyFileSync(join(crtDir, file), dest)
    check(dest, pin)
    verifySignature(dest)
  }
  writeFileSync(join(runtime, 'THIRD-PARTY.txt'), 'OpenSSL 3.5.5 (Visual Studio 2026 Git for Windows 2.53.0.windows.3), Copyright The OpenSSL Project Authors. Apache License 2.0.\nMicrosoft Visual C++ Redistributable, Copyright Microsoft Corporation. Visual Studio license terms apply.\n')
  const vectorDir = join(out, '.lbdb/extension/0.22.0/win_amd64/vector')
  mkdirSync(vectorDir, { recursive: true })
  copyFileSync(await input(cache, vec, 'https://extension.ladybugdb.com/v0.22.0/win_amd64/vector/' + vec,
    '00bafe3acf7cb4b71d2376a737c4c28b2dd861c5f284b005dca7b619bf26fee1'), join(vectorDir, vec))
  for (const file of ['adapter.cjs', 'protocol.cjs', 'worker.cjs', 'note-v1.cjs', 'erasure.cjs', 'obsidian-mirror.cjs', 'package.json', 'package-lock.json'])
    copyFileSync(join(source, file), join(out, file))
  run(join(runtime, 'node.exe'), ['--no-global-search-paths', '-e',
    "const a=require('node:assert/strict');a.equal(process.versions.node,'24.12.0');a.equal(process.arch,'x64');a.equal(require('@ladybugdb/core').VERSION,'0.22.1')"],
    { cwd: out, env: { SystemRoot: process.env.SystemRoot, Path: join(process.env.SystemRoot, 'System32') } })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args.length !== 3) throw new Error('Expected <fresh output> <download cache> <VS CRT redist directory>')
  const [target, cache, crt] = args.map(arg => resolve(arg))
  if (existsSync(target)) throw new Error('Choose a new Worker directory: ' + target)
  mkdirSync(dirname(target), { recursive: true })
  const scratch = mkdtempSync(join(dirname(target), '.asryna-prepare-'))
  const prepared = join(scratch, 'memory-database')
  await prepareWorker(prepared, cache, crt)
  renameSync(prepared, target)
}
