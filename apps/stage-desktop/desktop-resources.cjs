const fs = require('node:fs')
const path = require('node:path')
const { localWorkerResources } = require('./memory-database/client.cjs')

/**
 * Unicode-safe recursive copy using `mkdirSync` + `copyFileSync`.
 * Avoids Node 24 Windows `fs.cpSync` silent directory drops when paths contain non-ASCII (e.g. Chinese) characters.
 *
 * @param {string} source
 * @param {string} destination
 * @param {{ dereference?: boolean, disallowSymlinks?: boolean }} [options]
 */
function copyTreeSync(source, destination, options = {}) {
  const stat = options.dereference ? fs.statSync(source) : fs.lstatSync(source)
  if (stat.isSymbolicLink()) {
    if (options.disallowSymlinks) {
      throw new Error(`Refusing to copy symbolic link: ${source}`)
    }
    const target = fs.readlinkSync(source)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.symlinkSync(target, destination)
    return
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true })
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      copyTreeSync(path.join(source, entry.name), path.join(destination, entry.name), options)
    }
    return
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.copyFileSync(source, destination)
}

/**
 * Checks whether a path traverses an Electron `.asar` archive.
 * External OS processes (`node.exe`, `kernel.exe`, `powershell.exe`, Windows Shell APIs)
 * cannot read files inside virtual `.asar` archives.
 * @param {string} targetPath
 */
function isInsideAsar(targetPath) {
  return typeof targetPath === 'string' && /(?:^|[\\/])[^\\/]+\.asar(?:$|[\\/])/i.test(targetPath)
}

/**
 * @param {Array<string | undefined>} candidates
 * @param {{ requireExternalFile?: boolean, checkFile?: string }} [options]
 */
function pickExistingPath(candidates, options = {}) {
  for (const candidate of candidates) {
    if (!candidate) continue
    if (options.requireExternalFile && isInsideAsar(candidate)) continue
    const probe = options.checkFile ? path.join(candidate, options.checkFile) : candidate
    try {
      if (fs.existsSync(probe)) return candidate
    } catch {
      // Ignore unreadable candidate and fall through.
    }
  }
  return undefined
}

/**
 * Resolves runtime resources across unpackaged development and packaged/staged layouts
 * without writing to the installation directory or passing `.asar` paths to external processes.
 *
 * @param {{
 *   isPackaged?: boolean,
 *   appRoot?: string,
 *   resourcesPath?: string,
 *   env?: NodeJS.ProcessEnv,
 * }} [options]
 */
function resolveDesktopResources(options = {}) {
  const appRoot = options.appRoot ? path.resolve(options.appRoot) : __dirname
  const env = options.env ?? process.env
  const isPackaged = options.isPackaged ?? false
  const resourcesRoot = options.resourcesPath
    ? path.resolve(options.resourcesPath)
    : (typeof process.resourcesPath === 'string' && process.resourcesPath ? path.resolve(process.resourcesPath) : undefined)
  const unpackedAppRoot = /\.asar$/i.test(appRoot) ? `${appRoot}.unpacked` : undefined

  const explicitStageDist = !isPackaged && typeof env.AISLING_STAGE_DIST_DIR === 'string' && env.AISLING_STAGE_DIST_DIR.trim()
    ? path.resolve(env.AISLING_STAGE_DIST_DIR.trim())
    : undefined
  if (explicitStageDist && !path.isAbsolute(env.AISLING_STAGE_DIST_DIR.trim())) {
    throw new Error('stage-dist-override-must-be-absolute')
  }

  const stageDistCandidates = [
    explicitStageDist,
    path.join(appRoot, 'stage-dist'),
    resourcesRoot ? path.join(resourcesRoot, 'stage-dist') : undefined,
    ...(!isPackaged ? [path.resolve(appRoot, '..', 'stage-web', 'dist')] : []),
  ]
  const stageDistDir = pickExistingPath(stageDistCandidates, { checkFile: 'index.html' })
    ?? (explicitStageDist || (isPackaged
      ? path.join(appRoot, 'stage-dist')
      : path.resolve(appRoot, '..', 'stage-web', 'dist')))

  const workerResourcesDir = isPackaged
    ? path.join(resourcesRoot || appRoot, 'memory-database')
    : (env.AISLING_MEMORY_DB_P0_RESOURCES || localWorkerResources)

  const explicitKernel = !isPackaged && typeof env.AISLING_KERNEL_EXECUTABLE === 'string' && env.AISLING_KERNEL_EXECUTABLE.trim()
    ? path.resolve(env.AISLING_KERNEL_EXECUTABLE.trim())
    : undefined
  const kernelCandidates = [
    explicitKernel,
    resourcesRoot ? path.join(resourcesRoot, 'native', 'kernel.exe') : undefined,
    resourcesRoot ? path.join(resourcesRoot, 'kernel.exe') : undefined,
    unpackedAppRoot ? path.join(unpackedAppRoot, 'native', 'kernel.exe') : undefined,
    ...(!isPackaged ? [path.resolve(appRoot, '..', '..', 'external', 'kernel_c', 'build', 'Release', 'kernel.exe')] : []),
  ]
  const kernelExecutable = pickExistingPath(kernelCandidates, { requireExternalFile: true })
    ?? (explicitKernel || (isPackaged
      ? path.join(resourcesRoot || appRoot, 'native', 'kernel.exe')
      : path.resolve(appRoot, '..', '..', 'external', 'kernel_c', 'build', 'Release', 'kernel.exe')))

  const windowCaptureExecutable = isPackaged
    ? path.join(resourcesRoot || appRoot, 'native', 'window-capture.exe')
    : path.resolve(appRoot, '../../artifacts/native/win32-x64/window-capture.exe')

  const iconPngPath = pickExistingPath([
    resourcesRoot ? path.join(resourcesRoot, 'assets', 'desktop-mode.png') : undefined,
    unpackedAppRoot ? path.join(unpackedAppRoot, 'assets', 'desktop-mode.png') : undefined,
    path.join(appRoot, 'assets', 'desktop-mode.png'),
  ]) ?? path.join(appRoot, 'assets', 'desktop-mode.png')

  const windowsIconPath = pickExistingPath([
    resourcesRoot ? path.join(resourcesRoot, 'assets', 'desktop-mode.ico') : undefined,
    unpackedAppRoot ? path.join(unpackedAppRoot, 'assets', 'desktop-mode.ico') : undefined,
    path.join(appRoot, 'assets', 'desktop-mode.ico'),
  ]) ?? path.join(appRoot, 'assets', 'desktop-mode.ico')

  const shellWindowsIconPath = pickExistingPath([
    resourcesRoot ? path.join(resourcesRoot, 'assets', 'desktop-mode.ico') : undefined,
    unpackedAppRoot ? path.join(unpackedAppRoot, 'assets', 'desktop-mode.ico') : undefined,
    !isInsideAsar(appRoot) ? path.join(appRoot, 'assets', 'desktop-mode.ico') : undefined,
  ], { requireExternalFile: true })

  const relayScriptPath = path.join(appRoot, 'relay', 'alibaba-tts.cjs')

  return {
    isPackaged,
    appRoot,
    resourcesRoot,
    stageDistDir,
    workerResourcesDir,
    kernelExecutable,
    windowCaptureExecutable,
    iconPngPath,
    windowsIconPath,
    shellWindowsIconPath,
    relayScriptPath,
  }
}

/**
 * Stages a self-contained production resource layout into `targetDir` (with no
 * relative fallbacks into `stage-web` or `external/kernel_c`) to verify packaged
 * resource closure and read-only installation behavior.
 *
 * @param {{
 *   targetDir: string,
 *   desktopRoot?: string,
 *   stageDistSource?: string,
 *   workerResourcesSource?: string,
 *   kernelSource?: string,
 *   captureSource?: string,
 *   includeWorker?: boolean,
 * }} options
 */
function stageProductionLayout(options) {
  const desktopRoot = options.desktopRoot ? path.resolve(options.desktopRoot) : __dirname
  const targetDir = path.resolve(options.targetDir)
  const appDir = path.join(targetDir, 'resources', 'app')
  const resourcesDir = path.join(targetDir, 'resources')
  const stageDistSource = options.stageDistSource
    ? path.resolve(options.stageDistSource)
    : path.resolve(desktopRoot, '..', 'stage-web', 'dist')
  if (options.includeWorker !== false && !options.workerResourcesSource) throw new Error('Explicit prepared Worker directory required')
  const workerSource = options.workerResourcesSource && path.resolve(options.workerResourcesSource)
  const kernelSource = options.kernelSource
    ? path.resolve(options.kernelSource)
    : path.resolve(desktopRoot, '..', '..', 'external', 'kernel_c', 'build', 'Release', 'kernel.exe')

  if (!fs.existsSync(path.join(stageDistSource, 'index.html'))) {
    throw new Error(`Built Stage renderer not found at ${stageDistSource}`)
  }

  fs.mkdirSync(appDir, { recursive: true })
  fs.mkdirSync(path.join(resourcesDir, 'assets'), { recursive: true })
  fs.mkdirSync(path.join(resourcesDir, 'native'), { recursive: true })

  for (const entry of fs.readdirSync(desktopRoot, { withFileTypes: true })) {
    if (entry.name === 'note-formation-test-host.cjs' || entry.name === 'window-capture.cs' || entry.name === 'assets' || entry.name === 'node_modules' || entry.name.endsWith('.test.cjs') || entry.name.endsWith('-smoke.cjs') || entry.name === 'smoke.cjs') {
      continue
    }
    if (entry.name === 'memory-database') {
      for (const file of fs.readdirSync(path.join(desktopRoot, entry.name))) {
        if (file.endsWith('-fixture.cjs') || file.endsWith('.d.ts')) continue
        if (!/\.(cjs|json)$/.test(file)) continue
        copyTreeSync(path.join(desktopRoot, entry.name, file), path.join(appDir, entry.name, file), { disallowSymlinks: true })
      }
    } else {
      copyTreeSync(path.join(desktopRoot, entry.name), path.join(appDir, entry.name), { dereference: true })
    }
  }

  copyTreeSync(stageDistSource, path.join(appDir, 'stage-dist'), { dereference: true })

  const wsEntry = require.resolve('ws', { paths: [desktopRoot] })
  const wsPkgDir = path.dirname(require.resolve('ws/package.json', { paths: [desktopRoot] }))
  const stagedWsDir = path.join(appDir, 'node_modules', 'ws')
  fs.mkdirSync(path.dirname(stagedWsDir), { recursive: true })
  copyTreeSync(wsPkgDir, stagedWsDir, { dereference: true })
  if (!wsEntry.startsWith(wsPkgDir)) {
    throw new Error('Unexpected ws package resolution layout')
  }

  copyTreeSync(path.join(desktopRoot, 'assets'), path.join(resourcesDir, 'assets'), { dereference: true })
  fs.copyFileSync(options.captureSource ?? path.resolve(desktopRoot, '../../artifacts/native/win32-x64/window-capture.exe'), path.join(resourcesDir, 'native', 'window-capture.exe'))
  fs.copyFileSync(kernelSource, path.join(resourcesDir, 'native', 'kernel.exe'))

  if (options.includeWorker !== false) {
    const destWorker = path.join(resourcesDir, 'memory-database')
    fs.mkdirSync(destWorker, { recursive: true })
    const entries = ['runtime', 'node_modules', 'adapter.cjs', 'protocol.cjs', 'worker.cjs', 'note-v1.cjs',
      'erasure.cjs', 'obsidian-mirror.cjs', 'package.json', 'package-lock.json']
    if (fs.existsSync(path.join(workerSource, '.lbdb'))) entries.push('.lbdb')
    for (const item of entries) {
      const src = path.join(workerSource, item)
      copyTreeSync(src, path.join(destWorker, item), { disallowSymlinks: true })
    }
  }

  return { targetDir, appDir, resourcesDir }
}

module.exports = {
  copyTreeSync,
  isInsideAsar,
  resolveDesktopResources,
  stageProductionLayout,
}
