; Custom NSIS macros for Windows in-app updates:
; 1. customCheckAppRunning: uses Unicode nsProcess (avoids cmd/tasklist OEM codepage mismatch
;    with non-ASCII executable names) and waits for Electron child processes to exit cleanly.
; 2. customRemoveFiles: uses un.atomicRMDir only when $INSTDIR and $PLUGINSDIR are on the
;    same drive, avoiding cross-drive Rename failures (e.g. D:\ install vs C:\Temp).
; 3. customUnInstallCheck: recovers cleanly when an older uninstaller (v1.0.0-v1.0.2) aborts
;    due to cross-drive Rename during upgrade.

!macro customCheckAppRunning
  !define _CAP_ID ${__LINE__}
  StrCpy $R2 "0"
  ${if} ${isUpdated}
    StrCpy $R1 0
    ${DoWhile} $R1 < 20
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${if} $R0 != 0
        ${ExitDo}
      ${endif}
      StrCpy $R2 "1"
      Sleep 250
      IntOp $R1 $R1 + 1
    ${Loop}
  ${endif}

  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${if} $R0 == 0
    StrCpy $R2 "1"
    ${ifNot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK _cap_stop_${_CAP_ID}
      Quit
    ${endif}

    _cap_stop_${_CAP_ID}:
    DetailPrint `Closing running "${PRODUCT_NAME}"...`
    ${nsProcess::CloseProcess} "${APP_EXECUTABLE_FILENAME}" $R0

    StrCpy $R1 0
    ${DoWhile} $R1 < 8
      Sleep 250
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${if} $R0 != 0
        ${ExitDo}
      ${endif}
      IntOp $R1 $R1 + 1
    ${Loop}

    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${if} $R0 == 0
      _cap_kill_${_CAP_ID}:
      StrCpy $R1 0
      ${DoWhile} $R1 < 3
        ${nsProcess::KillProcess} "${APP_EXECUTABLE_FILENAME}" $R0
        Sleep 500
        ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
        ${if} $R0 != 0
          ${ExitDo}
        ${endif}
        IntOp $R1 $R1 + 1
      ${Loop}

      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${if} $R0 == 0
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY _cap_kill_${_CAP_ID}
        Quit
      ${endif}
    ${endif}
  ${endif}

  ${if} $R2 == "1"
    Sleep 300
  ${endif}
  ${nsProcess::Unload}
  !undef _CAP_ID
!macroend

!macro customRemoveFiles
  ${if} ${isUpdated}
    ${StdUtils.GetDrivePart} $R1 "$INSTDIR"
    ${StdUtils.GetDrivePart} $R2 "$PLUGINSDIR"
    ${if} $R1 == $R2
    ${andIf} $R1 != ""
      CreateDirectory "$PLUGINSDIR\old-install"

      Push ""
      Call un.atomicRMDir
      Pop $R0

      ${if} $R0 != 0
        DetailPrint "File is busy, aborting: $R0"

        Push ""
        Call un.restoreFiles
        Pop $R0

        Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
      ${endif}
    ${endif}
  ${endif}

  RMDir /r $INSTDIR
!macroend

!macro customUnInstallCheck
  ${if} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
    ClearErrors
    Return
  ${endif}

  ${if} $R0 != 0
    ${StdUtils.GetDrivePart} $R1 "$INSTDIR"
    ${StdUtils.GetDrivePart} $R2 "$PLUGINSDIR"
    ${if} $R1 != $R2
    ${andIf} $R1 != ""
    ${andIf} $R2 != ""
    ${andIf} $INSTDIR != ""
    ${andIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      DetailPrint `Old uninstaller failed across drives ($R1 vs $R2); cleaning $INSTDIR directly.`
      RMDir /r "$INSTDIR"
      ClearErrors
      Return
    ${endif}

    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    Quit
  ${endif}
!macroend
