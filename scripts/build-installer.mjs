import { build, Platform, Arch } from 'electron-builder'
import { dirname, join } from 'node:path'
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import resources from '../apps/stage-desktop/desktop-resources.cjs'

export async function buildInstaller(appDir, resourcesDir, output, electronDist) {
  // Let builder resolve the updater's production dependencies from pnpm's real tree.
  const desktop = createRequire(new URL('../apps/stage-desktop/package.json', import.meta.url))
  // Give the staged package its own identity before builder selects a workspace dependency tree.
  const manifest = join(appDir, 'package.json')
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), name: 'asryna', productName: 'Asryna' }))
  symlinkSync(dirname(desktop.resolve('electron-updater/package.json')), join(appDir, 'node_modules/electron-updater'), 'junction')
  await build({
    targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    publish: 'never',
    config: {
      appId: 'com.aisling.desktop',
      publish: { provider: 'github', owner: 'Aflodit555', repo: 'asryna' },
      allowMissingDependencies: false,
      productName: 'Asryna',
      directories: { app: appDir, output },
      electronLanguages: ['en-US', 'en-GB', 'zh-CN', 'zh-TW'],
      electronDist,
      electronVersion: readFileSync(join(electronDist, 'version'), 'utf8').trim(),
      npmRebuild: false,
      files: ['*.cjs', '*.mjs', 'desktop-awareness-policy.json', 'memory-subjects.json', 'worker-integrity.json',
        'relay/alibaba-tts.cjs', 'stage-dist/**/*', '!**/*.map',
        'memory-database/{client,erasure,note-v1,obsidian-mirror,protocol,runtime-target,store}.cjs'],
      // Copy the verified tree verbatim, including .lbdb, node_modules and package-lock.json.
      afterPack({ appOutDir }) {
        rmSync(join(appOutDir, 'resources/default_app.asar'), { force: true })
        for (const dir of ['assets', 'native', 'memory-database'])
          resources.copyTreeSync(join(resourcesDir, dir), join(appOutDir, 'resources', dir), { disallowSymlinks: true })
      },
      win: { icon: 'apps/stage-desktop/assets/desktop-mode.ico' },
      nsis: {
        artifactName: 'Asryna-Setup-${version}-${arch}.${ext}',
        oneClick: false,
        allowElevation: false,
        packElevateHelper: false,
        allowToChangeInstallationDirectory: true,
        deleteAppDataOnUninstall: false,
        include: 'scripts/asryna-installer.nsh',
      },
    },
  })
}
