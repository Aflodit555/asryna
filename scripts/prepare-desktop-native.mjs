import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, statSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = join(root, 'artifacts/native/win32-x64')

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true, ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(command + ' failed: ' + result.status)
}

export function prepareCapture(force = false) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 build host required')
  mkdirSync(out, { recursive: true })
  const framework = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319')
  const source = join(root, 'apps/stage-desktop/window-capture.cs')
  const executable = join(out, 'window-capture.exe')
  if (!force && existsSync(executable) && statSync(executable).mtimeMs > statSync(source).mtimeMs) return executable
  const temp = join(out, randomUUID() + '.exe')
  const refs = ['System.Drawing.dll', 'WPF/UIAutomationClient.dll', 'WPF/UIAutomationTypes.dll', 'WPF/WindowsBase.dll']
  run(join(framework, 'csc.exe'), ['/nologo', '/platform:x64', '/optimize+', '/target:exe', '/out:' + temp,
    ...refs.map(file => '/reference:' + join(framework, file)), source])
  renameSync(temp, executable)
  return executable
}

export function prepareNative() {
  const capture = prepareCapture(true)
  const build = join(out, 'cmake')
  run('cmake', ['-S', join(root, 'external/kernel_c'), '-B', build, '-A', 'x64',
    '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded'])
  run('cmake', ['--build', build, '--config', 'Release'])
  const kernel = join(out, 'kernel.exe')
  copyFileSync(join(build, 'Release/kernel.exe'), kernel)
  return { capture, kernel }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) prepareNative()

