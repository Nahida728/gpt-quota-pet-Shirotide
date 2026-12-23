!macro customHeader
  ShowInstDetails show
  !ifdef BUILD_UNINSTALLER
    ShowUninstDetails show
  !endif
!macroend

; The stock process check can stop unrelated programs with similar paths.
; Check the actual application file in VerifyTarget instead.
!macro customCheckAppRunning
  SetDetailsPrint both
!macroend

!macro CheckEntry NAME
  System::Call 'kernel32::GetFileAttributesW(w "${NAME}") i.r7'
  ${If} $7 != -1
    IntOp $7 $7 & 0x400
    ${If} $7 != 0
      Goto InvalidDirectory
    ${EndIf}
  ${EndIf}
!macroend

!macro VerifyTarget
  SetDetailsPrint both
  StrLen $7 "$INSTDIR"
  ${If} $7 <= 3
  ${OrIf} ${FileExists} "$INSTDIR\.git"
  ${OrIf} ${FileExists} "$INSTDIR\package.json"
  ${OrIf} ${FileExists} "$INSTDIR\AGENTS.md"
    Goto InvalidDirectory
  ${EndIf}
  ; CHECK_ENTRIES
  ReadRegStr $7 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $7 == "$INSTDIR"
  ${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${AndIf} ${FileExists} "$INSTDIR\resources\app.asar"
    StrCpy $8 0
    CheckInUse:
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}",i 0x40000000,i 0,p 0,i 3,i 0,p 0) p.r7'
      ${If} $7 == -1
        IntOp $8 $8 + 1
        ${If} $8 < 8
          Sleep 400
          Goto CheckInUse
        ${EndIf}
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY CheckInUse
        SetErrorLevel 2
        Abort
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r7)'
  ${Else}
    !ifdef BUILD_UNINSTALLER
      Goto InvalidDirectory
    !else
      FindFirst $7 $8 "$INSTDIR\*.*"
      ${DoWhile} $8 != ""
        ${If} $8 != "."
        ${AndIf} $8 != ".."
          FindClose $7
          Goto InvalidDirectory
        ${EndIf}
        FindNext $7 $8
      ${Loop}
      FindClose $7
    !endif
  ${EndIf}
  ClearErrors
  Goto DirectoryOK
  InvalidDirectory:
    ${If} $LANGUAGE == 2052
    ${OrIf} $LANGUAGE == 1028
      MessageBox MB_OK|MB_ICONSTOP "目录不匹配。请选择空文件夹或白汐原安装目录。" /SD IDOK
    ${Else}
      MessageBox MB_OK|MB_ICONSTOP "Use an empty folder or the registered Shirotide installation." /SD IDOK
    ${EndIf}
    SetErrorLevel 3
    Abort
  DirectoryOK:
!macroend

!macro customInstall
  ; Keep the cache used by differential updates.
  ${If} $installMode == "all"
    SetShellVarContext current
  ${EndIf}
  !insertmacro copyFile "$EXEPATH" "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
!macroend

!macro customRemoveFiles
  !insertmacro VerifyTarget
  SetOutPath "$TEMP"
  ; REMOVE_ENTRIES
  RMDir "$INSTDIR"
  ClearErrors
!macroend
