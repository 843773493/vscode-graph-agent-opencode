; 文件占用和桌面关闭交给 OS；后台停止仍由 windows-lifecycle.mjs 调用原 Launcher。
!macro ProcessFunctions PREFIX
Function ${PREFIX}AcquireInstallationMutex
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Global\BoxTeam-Installation") p.r0 ?e'
  Pop $1
  ${If} $0 == 0
    MessageBox MB_ICONSTOP|MB_OK "无法取得安装锁，Windows 错误码：$1" /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
  ${If} $1 == 183
    MessageBox MB_ICONSTOP|MB_OK "另一个安装或卸载正在进行，请稍后重试。" /SD IDOK
    SetErrorLevel 1618
    Quit
  ${EndIf}
  ; 句柄由安装进程持有至退出，异常退出也由 OS 自动释放。
FunctionEnd

Function ${PREFIX}BeginRestartManager
  System::Call 'rstrtmgr::RmStartSession(*i .r0, i 0, w .r1) i .r2'
  ${If} $2 != 0
    DetailPrint "无法创建 Windows Restart Manager 会话：$2"
    !insertmacro Fail "${PREFIX}" "无法检查程序文件占用（$2），原程序保留。"
  ${EndIf}
  StrCpy $RmSession $0
FunctionEnd

Function ${PREFIX}CloseInstalledApplications
  Call ${PREFIX}BeginRestartManager
  Push "$INSTDIR\runtime\desktop\boxteam.exe"
  Call ${PREFIX}RegisterExecutable
  ; 先让桌面保存并正常退出，此时后台仍可处理保存请求。禁止强制关闭。
  System::Call 'rstrtmgr::RmShutdown(i $RmSession, i 0, p 0) i .r0'
  System::Call 'rstrtmgr::RmEndSession(i $RmSession) i .r1'
  ${If} $0 != 0
    DetailPrint "正常关闭桌面失败：$0。请保存内容并关闭程序后重试。"
    !insertmacro Fail "${PREFIX}" "原程序未替换；Windows 未确认桌面正常退出。"
  ${EndIf}
FunctionEnd

Function ${PREFIX}CheckProgramFiles
  Call ${PREFIX}BeginRestartManager
  Push "$INSTDIR\BoxTeam.exe"
  Call ${PREFIX}RegisterExecutable
  Push "$INSTDIR\BoxTeamDoctor.exe"
  Call ${PREFIX}RegisterExecutable
  Push "$INSTDIR\runtime\desktop\boxteam.exe"
  Call ${PREFIX}RegisterExecutable
  Push "$INSTDIR\runtime\node\node.exe"
  Call ${PREFIX}RegisterExecutable
  Push "$INSTDIR\runtime\python\python.exe"
  Call ${PREFIX}RegisterExecutable
  Push "$INSTDIR\runtime\chromium\chrome.exe"
  Call ${PREFIX}RegisterExecutable
  ; 正常停止后仍被其它进程占用时只拒绝替换，不替其它 Home 终止进程。
  System::Call 'rstrtmgr::RmGetList(i $RmSession, *i .r0, *i 0 r1, p 0, *i .r2) i .r3'
  System::Call 'rstrtmgr::RmEndSession(i $RmSession) i .r2'
  ${If} $3 != 0
  ${OrIf} $0 != 0
    DetailPrint "程序资产仍被进程使用，错误码 $3，涉及 $0 个进程。"
    !insertmacro Fail "${PREFIX}" "请关闭使用该安装目录的程序后重试；未终止其它实例。"
  ${EndIf}
FunctionEnd

Function ${PREFIX}RegisterExecutable
  Exch $0
  Push $3
  IfFileExists "$0" 0 done
  System::Call 'rstrtmgr::RmRegisterResources(i $RmSession, i 1, *w r0, i 0, p 0, i 0, p 0) i .r3'
  ${If} $3 != 0
    System::Call 'rstrtmgr::RmEndSession(i $RmSession)'
    !insertmacro Fail "${PREFIX}" "无法登记程序文件占用：$0，错误码 $3"
  ${EndIf}
  done:
  Pop $3
  Pop $0
FunctionEnd
!macroend
!insertmacro ProcessFunctions ""
!insertmacro ProcessFunctions "un."

!ifdef ONLINE_UPDATE
Function WaitForUpdateDesktopRelease
  Call BeginRestartManager
  Push "$INSTDIR\runtime\desktop\boxteam.exe"
  Call RegisterExecutable
  StrCpy $4 90
  poll:
    System::Call 'rstrtmgr::RmGetList(i $RmSession, *i .r0, *i 0, p 0, *i .r2) i .r3'
    ${If} $3 == 0
    ${AndIf} $0 == 0
      System::Call 'rstrtmgr::RmEndSession(i $RmSession)'
      Return
    ${EndIf}
    ${If} $3 == 234 ; ERROR_MORE_DATA：仍有进程持有桌面程序。
    ${AndIf} $4 > 0
      Sleep 500
      IntOp $4 $4 - 1
      Goto poll
    ${EndIf}
    System::Call 'rstrtmgr::RmEndSession(i $RmSession)'
    !insertmacro Fail "" "桌面未释放程序文件（$3）。请保存工作并退出 BoxTeam 后重试。"
FunctionEnd
!endif
