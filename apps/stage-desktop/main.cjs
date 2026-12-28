const { app, dialog } = require('electron')
const { startDesktop } = require('./desktop-app.cjs')
const { createStartupDiagnostics } = require('./startup-diagnostics.cjs')
const startupDiagnostic = createStartupDiagnostics(app)
let checkingProfile = true

// This file is the executable Electron entry declared by package.json. Keep it
// unconditional: Electron's app entry is not a Node CLI and must not depend on
// `require.main === module` to decide whether to create the real window.
console.log('[desktop] main started')
console.log(`[desktop] electron version: ${process.versions.electron}`)

function startupErrorDialogMessage(error, chinese) {
  const code = error?.message
  if (code === 'memory-maintenance-active') {
    return {
      title: chinese ? '记忆无法启动' : 'Memory could not start',
      body: chinese
        ? '记忆正在进行离线维护。请等待维护完成后再启动。'
        : 'Offline memory maintenance is in progress. Wait for it to finish before starting.',
    }
  }
  if (code === 'dual-memory-profiles-detected') {
    const detail = [error.legacyPath, error.formalPath].filter(Boolean).join('\n')
    return {
      title: chinese ? '检测到两份用户资料' : 'Multiple Asryna profiles detected',
      body: chinese
        ? `同时检测到旧版与新版用户资料目录。为保护数据安全，Asryna 未覆盖、合并或隐藏其中任何一份资料，请归档停用不需要的一份后再启动：\n${detail}`
        : `Both legacy and current Asryna profile directories exist. Neither profile was modified or hidden. Archive or retire the unused directory before starting:\n${detail}`,
    }
  }
  if (code === 'profile-initialization-worker-unavailable' || code === 'memory-worker-unavailable') {
    return {
      title: chinese ? '记忆组件不可用' : 'Memory Worker unavailable',
      body: chinese
        ? '本地记忆运行组件（Memory Worker）无法正常运行。请保留现有资料文件，并检查应用安装是否完整。'
        : 'The local Memory Worker could not run. Keep your profile files and check that the installation is complete.',
    }
  }
  if (code === 'memory-database-locked') {
    return {
      title: chinese ? '记忆数据库正被占用' : 'Memory database in use',
      body: chinese
        ? '无法取得记忆数据库文件锁。请关闭正在使用该数据库的程序后重新启动 Asryna。'
        : 'Asryna could not lock the memory database. Close the program using it and restart Asryna.',
    }
  }
  if (code === 'memory-startup-timeout') {
    return {
      title: chinese ? '记忆启动超时' : 'Memory startup timed out',
      body: chinese
        ? '记忆系统未能在规定时间内完成启动。请保留现有资料文件，并尝试重新启动应用。'
        : 'Memory startup took too long. Keep your profile files and try restarting the app.',
    }
  }
  if (code === 'memory-recovery-failed') {
    return {
      title: chinese ? '记忆无法启动' : 'Memory could not start',
      body: chinese
        ? '记忆系统未能完成初始化或恢复。请保留现有资料文件，并尝试重新启动应用。'
        : 'Memory setup or recovery could not finish. Keep your profile files and try restarting the app.',
    }
  }
  if (code === 'profile-initialization-failed') {
    return {
      title: chinese ? '首次初始化未完成' : 'Initial profile setup incomplete',
      body: chinese
        ? '首次初始化本地记忆数据库时未完成，未标记为已就绪。重新启动时将自动继续初始化。'
        : 'Initial setup of the local memory database did not finish and was not marked ready. Launch Asryna again to retry.',
    }
  }
  if (code === 'retired-memory-profile') {
    return {
      title: chinese ? '资料目录已封存' : 'Profile has been retired',
      body: chinese
        ? '当前选择的资料目录已归档封存，不能直接用于启动。'
        : 'The selected profile directory has been archived and retired.',
    }
  }
  if ([
    'note-v2-profile-requires-explicit-mode',
    'legacy-memory-profile-cannot-use-v2',
    'unmarked-memory-state-requires-migration',
    'unknown-memory-authority',
    'invalid-formation-jobs',
    'migration-not-committed',
    'invalid-migration-state',
    'memory-migration-requires-standard-main',
    'migration-archive-required',
    'unsafe-migration-path',
    'unified-memory-profile-not-prepared',
    'unified-erasure-journals-require-reconciliation',
  ].includes(code)) {
    return {
      title: chinese ? '记忆无法启动' : 'Memory could not start',
      body: chinese
        ? '当前资料需要核对记忆格式或迁移状态。为保护数据，启动已停止。请保留现有资料文件。'
        : 'The memory format or migration state requires review. Startup stopped to protect your data. Keep your profile files.',
    }
  }
  if (['invalid-unified-memory-profile', 'invalid-initialized-memory-profile', 'corrupt-memory-profile',
    'memory-database-schema'].includes(code)) {
    return {
      title: chinese ? '记忆无法启动' : 'Memory could not start',
      body: chinese
        ? '记忆资料缺失、损坏或格式不兼容。已停止启动，请保留资料文件以便恢复。'
        : 'Memory files are missing, damaged, or incompatible. Startup stopped. Keep your profile files for recovery.',
    }
  }
  return undefined
}

Promise.resolve().then(() => {
  startupDiagnostic('profile-check', { phase: 'profile' })
  const profileContext = require('./desktop-profile.cjs').configureDefaultProfile(app, {}, true)
  checkingProfile = false
  startupDiagnostic('profile-checked', { status: profileContext.status })
  if (profileContext.scope === 'dev' && profileContext.detectedUserProfiles?.length) {
    console.log(
      `[desktop] Using isolated development profile: ${profileContext.profile}\n`
      + `[desktop] Existing user profile(s) untouched: ${profileContext.detectedUserProfiles.join(', ')}\n`
      + '[desktop] Run `pnpm start:user` (or set AISLING_PROFILE_SCOPE=user) to launch against your user profile.',
    )
  }
  // Resolve the target profile and decoupled session/log paths before changing the display name.
  app.setName('Asryna')
  return startDesktop({
    show: true,
    diagnostics: true,
    noteOnlyForNewProfiles: true,
    requireUnifiedProfile: profileContext.requireUnifiedProfile,
    profileContext,
    startupDiagnostic,
  })
}).catch((error) => {
  startupDiagnostic('startup-failed', {
    phase: checkingProfile ? 'profile' : error?.phase,
    category: error?.message, code: error?.code ?? error?.message, causeCode: error?.causeCode,
  })
  console.error('[desktop] startup failed')
  const chinese = app.getLocale().toLowerCase().startsWith('zh')
  const message = startupErrorDialogMessage(error, chinese)
  if (message) {
    dialog.showErrorBox(message.title, message.body)
  }
  app.quit()
})
