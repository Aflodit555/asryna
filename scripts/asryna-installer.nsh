!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; Replace the default kill loop for both installation and uninstallation.
!macro customCheckAppRunning
  ; quitAndInstall spawns Setup before Electron quits. Only the updater may wait.
  StrCpy $1 0
  ${If} ${isUpdated}
    StrCpy $1 100
  ${EndIf}
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $0
  ${DoWhile} $0 == 0
    ${If} $1 == 0
      ${ExitDo}
    ${EndIf}
    Sleep 100
    IntOp $1 $1 - 1
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $0
  ${Loop}
  ${nsProcess::Unload}
  ${If} $0 != 603 ; process not found is the only safe result
    MessageBox MB_OK|MB_ICONEXCLAMATION "Please exit Asryna completely and try again." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}

  ; The stock uninstaller removes the install tree recursively. Never adopt
  ; an unrelated populated folder or use a profile as the install root.
  !ifndef BUILD_UNINSTALLER
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $INSTDIR == "$APPDATA\Asryna"
    ${OrIf} $INSTDIR == "$APPDATA\@aisling\stage-desktop-note-v2"
    ${OrIf} $INSTDIR == "$LOCALAPPDATA\Asryna"
      Goto unsafeDirectory
    ${EndIf}
    ${If} $INSTDIR != $0
      FindFirst $0 $1 "$INSTDIR\*"
      ${DoWhile} $1 != ""
        ${If} $1 != "."
        ${AndIf} $1 != ".."
          FindClose $0
          unsafeDirectory:
          MessageBox MB_OK|MB_ICONEXCLAMATION "Choose a separate, empty folder for Asryna." /SD IDOK
          SetErrorLevel 3
          Quit
        ${EndIf}
        FindNext $0 $1
      ${Loop}
      FindClose $0
    ${EndIf}
  !endif
!macroend
