Unicode true

!ifndef VERSION
  !error "VERSION is required"
!endif
!ifndef INPUTDIR
  !error "INPUTDIR is required"
!endif
!ifndef OUTPUT
  !error "OUTPUT is required"
!endif

!define MUI_ICON "${INPUTDIR}\runtime\application\resources\branding\icon.ico"
!define MUI_UNICON "${INPUTDIR}\runtime\application\resources\branding\icon.ico"
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "WordFunc.nsh"

Name "BoxTeam"
OutFile "${OUTPUT}"
InstallDir "$PROGRAMFILES64\BoxTeam"
InstallDirRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "InstallLocation"
RequestExecutionLevel admin
ShowInstDetails show
ShowUninstDetails show

Var PreviousInstall
Var PreviousVersion
Var Incoming
Var Backup
Var Replacing
Var RemovalFailed
Var RmSession

; 只替换这些程序资产；Home、工作区和安装目录中的其它文件均不参与。
!macro ProgramEntries ACTION
  !insertmacro ${ACTION} "launcher" "directory"
  !insertmacro ${ACTION} "runtime" "directory"
  !insertmacro ${ACTION} "BoxTeam.exe" "file"
  !insertmacro ${ACTION} "BoxTeamDoctor.exe" "file"
  !insertmacro ${ACTION} "boxteam.cmd" "file"
  !insertmacro ${ACTION} "boxteam-doctor.cmd" "file"
  !insertmacro ${ACTION} "README.txt" "file"
  !insertmacro ${ACTION} "Uninstall.exe" "file"
!macroend

!macro LogFunction PREFIX
Function ${PREFIX}LogMessage
  Exch $0
  Push $1
  DetailPrint "$0"
  FileOpen $1 "$TEMP\BoxTeam-install.log" a
  FileSeek $1 0 END
  FileWriteUTF16LE $1 "$0$\r$\n"
  FileClose $1
  Pop $1
  Pop $0
FunctionEnd
!macroend
!insertmacro LogFunction ""
!insertmacro LogFunction "un."

!macro Fail PREFIX MESSAGE
  Push "${MESSAGE}"
  Call ${PREFIX}LogMessage
  MessageBox MB_ICONSTOP|MB_OK "${MESSAGE}$\r$\n安装日志：$TEMP\BoxTeam-install.log" /SD IDOK
  Abort
!macroend

Function .onInit
  Push "开始安装 ${VERSION}：$INSTDIR"
  Call LogMessage
  Call AcquireInstallationMutex
  SetRegView 64
  ReadRegStr $PreviousInstall HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "InstallLocation"
  ReadRegStr $PreviousVersion HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "DisplayVersion"
  ${If} $PreviousInstall != ""
    StrCpy $INSTDIR $PreviousInstall
    ${VersionCompare} $PreviousVersion "${VERSION}" $0
    ${If} $0 == 1
      Push "拒绝降级：已安装 $PreviousVersion，请求 ${VERSION}"
      Call LogMessage
      MessageBox MB_ICONSTOP|MB_OK "已安装 $PreviousVersion，不能用 ${VERSION} 覆盖较新版本。" /SD IDOK
      SetErrorLevel 1638
      Quit
    ${EndIf}
  ${EndIf}
FunctionEnd

Function ValidateInstallationDirectory
  ${If} $PreviousInstall != ""
    GetFullPathName $0 $INSTDIR
    GetFullPathName $1 $PreviousInstall
    ${If} $0 != $1
      MessageBox MB_ICONSTOP|MB_OK "升级请使用原安装目录：$PreviousInstall" /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

!macro RejectUnregisteredEntry ENTRY KIND
  ${If} ${FileExists} "$INSTDIR\${ENTRY}"
    !insertmacro Fail "" "目录中已有未登记的程序资产：$INSTDIR\${ENTRY}。请选择空目录，原文件未修改。"
  ${EndIf}
!macroend

; 同一份清理实现用于安装回滚和卸载，只处理传入的程序资产目录。
!macro RemovalFunction PREFIX
Function ${PREFIX}RemoveProgramTree
  Exch $0
  Push $1
  Push $2
  FindFirst $1 $2 "$0\*"
  loop:
    StrCmp $2 "" done
    StrCmp $2 "." next
    StrCmp $2 ".." next
    ClearErrors
    IfFileExists "$0\$2\*" 0 file
      Push "$0\$2"
      Call ${PREFIX}RemoveProgramTree
      RMDir "$0\$2"
      Goto checked
    file:
      SetFileAttributes "$0\$2" NORMAL
      Delete "$0\$2"
    checked:
      ${If} ${Errors}
        DetailPrint "无法删除程序资产：$0\$2"
        StrCpy $RemovalFailed 1
      ${EndIf}
    next:
      FindNext $1 $2
      Goto loop
  done:
  FindClose $1
  ClearErrors
  Pop $2
  Pop $1
  Pop $0
FunctionEnd
!macroend
!insertmacro RemovalFunction ""
!insertmacro RemovalFunction "un."

!include "${__FILEDIR__}\windows-processes.nsh"

!macro BackupEntry ENTRY KIND
  IfFileExists "$INSTDIR\${ENTRY}" 0 backup_done_${ENTRY}
  ClearErrors
  Rename "$INSTDIR\${ENTRY}" "$Backup\${ENTRY}"
  IfErrors 0 backup_done_${ENTRY}
    !insertmacro Fail "" "无法备份 ${ENTRY}，停止替换。"
  backup_done_${ENTRY}:
!macroend

!macro InstallEntry ENTRY KIND
  IfFileExists "$Incoming\${ENTRY}" 0 install_done_${ENTRY}
  ClearErrors
  Rename "$Incoming\${ENTRY}" "$INSTDIR\${ENTRY}"
  IfErrors 0 install_done_${ENTRY}
    !insertmacro Fail "" "无法安装 ${ENTRY}，恢复原程序。"
  install_done_${ENTRY}:
!macroend

!macro RemoveEntry ROOT ENTRY KIND PREFIX
  IfFileExists "${ROOT}\${ENTRY}" 0 remove_done_${ENTRY}
  ClearErrors
  !if "${KIND}" == "directory"
    Push "${ROOT}\${ENTRY}"
    Call ${PREFIX}RemoveProgramTree
    RMDir "${ROOT}\${ENTRY}"
  !else
    SetFileAttributes "${ROOT}\${ENTRY}" NORMAL
    Delete "${ROOT}\${ENTRY}"
  !endif
  ${If} ${Errors}
    StrCpy $RemovalFailed 1
    DetailPrint "无法删除：${ROOT}\${ENTRY}"
  ${EndIf}
  remove_done_${ENTRY}:
!macroend

!macro RestoreEntry ENTRY KIND
  ; 没有旧副本时，只有整轮备份已完成才允许移除本轮新建资产。
  IfFileExists "$Backup\${ENTRY}" restore_${ENTRY}
  ${If} $Replacing != 2
    Goto restore_done_${ENTRY}
  ${EndIf}
  restore_${ENTRY}:
  !insertmacro RemoveEntry "$INSTDIR" "${ENTRY}" "${KIND}" ""
  IfFileExists "$Backup\${ENTRY}" 0 restore_done_${ENTRY}
  ClearErrors
  Rename "$Backup\${ENTRY}" "$INSTDIR\${ENTRY}"
  ${If} ${Errors}
    StrCpy $RemovalFailed 1
    DetailPrint "旧副本保留在：$Backup\${ENTRY}"
  ${EndIf}
  restore_done_${ENTRY}:
!macroend

Function RollbackInstallation
  ${If} $Replacing != ""
    StrCpy $RemovalFailed 0
    !insertmacro ProgramEntries RestoreEntry
    RMDir "$Backup"
    ${If} $RemovalFailed == 1
      MessageBox MB_ICONSTOP|MB_OK "恢复未完全成功。旧程序副本保留在 $Backup，请勿删除。" /SD IDOK
    ${EndIf}
    StrCpy $Replacing ""
    ${If} $PreviousInstall != ""
      WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "DisplayVersion" "$PreviousVersion"
      WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "InstallLocation" "$PreviousInstall"
    ${Else}
      DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam"
      Delete "$DESKTOP\BoxTeam.lnk"
      Delete "$SMPROGRAMS\BoxTeam\BoxTeam.lnk"
      Delete "$SMPROGRAMS\BoxTeam\BoxTeam Doctor.lnk"
      RMDir "$SMPROGRAMS\BoxTeam"
    ${EndIf}
  ${EndIf}
  ${If} $Incoming != ""
    RMDir /r "$Incoming"
  ${EndIf}
FunctionEnd

Function .onInstFailed
  Call RollbackInstallation
FunctionEnd

Function StartApplication
  ; 由原生启动器委托桌面 Shell 启动，避免把安装器的管理员权限传给应用。
  System::Call 'kernel32::SetEnvironmentVariableW(w "BOXTEAM_NO_PAUSE", w "1")'
  ExecWait '"$INSTDIR\BoxTeam.exe" --installer-launch' $0
  ${If} $0 != 0
    MessageBox MB_ICONSTOP|MB_OK "程序已安装，但启动失败（$0）。请从桌面快捷方式重试。" /SD IDOK
    SetErrorLevel 1
  ${EndIf}
FunctionEnd

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "BoxTeam"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "BoxTeam Windows Installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "BoxTeam"

!define MUI_ABORTWARNING
!define MUI_CUSTOMFUNCTION_ABORT RollbackInstallation
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE ValidateInstallationDirectory
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION StartApplication
!define MUI_FINISHPAGE_RUN_TEXT "启动 BoxTeam"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "BoxTeam" MainSection
  SetShellVarContext all
  Call ValidateInstallationDirectory
  ${If} $PreviousInstall == ""
    !insertmacro ProgramEntries RejectUnregisteredEntry
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\.boxteam-previous\*"
    !insertmacro Fail "" "检测到上次安装的旧程序副本，请先处理 $INSTDIR\.boxteam-previous。"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\.boxteam-incoming\*"
    !insertmacro Fail "" "检测到上次安装的待安装目录，请先处理 $INSTDIR\.boxteam-incoming。"
  ${EndIf}
  StrCpy $Incoming "$INSTDIR\.boxteam-incoming"
  StrCpy $Backup "$INSTDIR\.boxteam-previous"
  SetOutPath "$Incoming"
  ClearErrors
  File /r "${INPUTDIR}\*"
  ${If} ${Errors}
    !insertmacro Fail "" "新程序解包失败，原程序未修改。"
  ${EndIf}
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=windows-lifecycle.mjs "${__FILEDIR__}\windows-lifecycle.mjs"
  System::Call 'kernel32::SetEnvironmentVariableW(w "BOXTEAM_NO_PAUSE", w "1")'
  ${If} $PreviousInstall != ""
    Call CloseInstalledApplications
    nsExec::ExecToStack /TIMEOUT=180000 '"$Incoming\runtime\node\node.exe" "$PLUGINSDIR\windows-lifecycle.mjs" "$INSTDIR"'
    Pop $0
    Pop $1
    Push "$1"
    Call LogMessage
    ${If} $0 != 0
      !insertmacro Fail "" "后台未确认停止（$0），原程序未替换。详见安装日志。"
    ${EndIf}
    Call CheckProgramFiles
  ${EndIf}
  ClearErrors
  CreateDirectory "$Backup"
  ${If} ${Errors}
    !insertmacro Fail "" "无法创建旧程序备份目录，原程序未替换。"
  ${EndIf}
  StrCpy $Replacing 1
  !insertmacro ProgramEntries BackupEntry
  StrCpy $Replacing 2
  !insertmacro ProgramEntries InstallEntry
  ClearErrors
  CopyFiles /SILENT "$PLUGINSDIR\windows-lifecycle.mjs" "$INSTDIR\launcher\windows-lifecycle.mjs"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  ${If} ${Errors}
    !insertmacro Fail "" "安装维护入口写入失败，恢复原程序。"
  ${EndIf}
  SetOutPath "$INSTDIR"

  ClearErrors
  CreateDirectory "$SMPROGRAMS\BoxTeam"
  CreateShortCut "$SMPROGRAMS\BoxTeam\BoxTeam.lnk" "$INSTDIR\BoxTeam.exe" "" "$INSTDIR\BoxTeam.exe" 0
  CreateShortCut "$SMPROGRAMS\BoxTeam\BoxTeam Doctor.lnk" "$INSTDIR\BoxTeamDoctor.exe" "--json" "$INSTDIR\BoxTeamDoctor.exe" 0
  CreateShortCut "$DESKTOP\BoxTeam.lnk" "$INSTDIR\BoxTeam.exe" "" "$INSTDIR\BoxTeam.exe" 0
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "DisplayName" "BoxTeam"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "DisplayIcon" '"$INSTDIR\BoxTeam.exe",0'
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam" "NoRepair" 1
  ${If} ${Errors}
    !insertmacro Fail "" "快捷方式或安装记录写入失败，恢复原程序。"
  ${EndIf}
  StrCpy $Replacing ""
  Push "$Backup"
  StrCpy $RemovalFailed 0
  Call RemoveProgramTree
  RMDir "$Backup"
  RMDir /r "$Incoming"
  ${If} $RemovalFailed == 1
    MessageBox MB_ICONEXCLAMATION|MB_OK "新版已安装，旧程序清理未完成：$Backup。用户数据未删除。" /SD IDOK
  ${EndIf}
SectionEnd

Function un.onInit
  Call un.AcquireInstallationMutex
  SetRegView 64
  SetShellVarContext all
FunctionEnd

!macro UninstallEntry ENTRY KIND
  !insertmacro RemoveEntry "$INSTDIR" "${ENTRY}" "${KIND}" "un."
!macroend

Section "Uninstall"
  Call un.CloseInstalledApplications
  nsExec::ExecToStack /TIMEOUT=180000 '"$INSTDIR\runtime\node\node.exe" "$INSTDIR\launcher\windows-lifecycle.mjs" "$INSTDIR"'
  Pop $0
  Pop $1
  Push "$1"
  Call un.LogMessage
  ${If} $0 != 0
    !insertmacro Fail "un." "后台未确认停止（$0），未卸载程序。"
  ${EndIf}
  Call un.CheckProgramFiles
  StrCpy $RemovalFailed 0
  !insertmacro ProgramEntries UninstallEntry
  ${If} $RemovalFailed == 1
    !insertmacro Fail "un." "部分程序文件仍被占用；用户数据与安装记录已保留，请关闭程序后重试。"
  ${EndIf}
  Delete "$DESKTOP\BoxTeam.lnk"
  Delete "$SMPROGRAMS\BoxTeam\BoxTeam.lnk"
  Delete "$SMPROGRAMS\BoxTeam\BoxTeam Doctor.lnk"
  RMDir "$SMPROGRAMS\BoxTeam"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\BoxTeam"
  RMDir "$INSTDIR"
SectionEnd
