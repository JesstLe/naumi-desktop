; Only presentation + observed post-install startup. The stock engine still
; owns elevation, old-version removal, extraction, registration and shortcuts.
Var NaumiUpdateRetry
Var NaumiUpdateAttempts
Var NaumiUpdateLaunchPending

Function NaumiUpdateDone
  !insertmacro NaumiShell "" "软件更新"
  !insertmacro NaumiMotion orbit -1 0
  !insertmacro NaumiStatus "正在打开 Naumi" "新版本已安装。Naumi 启动后，此窗口会自动关闭。"
  !insertmacro NaumiButton 406 388 88 44 "关闭" action-close NaumiNext
  !insertmacro NaumiButton 506 388 160 44 "重新打开" action-reopen NaumiUpdateLaunch
  StrCpy $NaumiUpdateRetry $NaumiAction
  EnableWindow $NaumiUpdateRetry 0
  StrCpy $NaumiUpdateLaunchPending "0"
  StrCpy $NaumiUpdateAttempts -1
  ; One stable timer: do not replace a timer from inside its callback.
  ${NSD_CreateTimer} NaumiUpdatePoll 2000
  nsDialogs::Show
  ${NSD_KillTimer} NaumiUpdatePoll
FunctionEnd

Function NaumiUpdateLaunch
  ${If} $NaumiUpdateLaunchPending == "1"
    Return
  ${EndIf}
  StrCpy $NaumiUpdateLaunchPending "1"
  StrCpy $NaumiUpdateAttempts 0
  EnableWindow $NaumiUpdateRetry 0
  ${If} $NaumiAnimate == 1
    ${NSD_Anim_Play} $NaumiMotion
  ${EndIf}
  ${NSD_SetText} $NaumiHeadingText "正在打开 Naumi"
  ${NSD_SetText} $NaumiStatusText "新版本已安装。Naumi 启动后，此窗口会自动关闭。"
  Call StartApp
FunctionEnd

Function NaumiUpdatePoll
  ${If} $NaumiUpdateAttempts == -1
    Call NaumiUpdateLaunch
    Return
  ${EndIf}
  ${If} $NaumiUpdateLaunchPending != "1"
    Return
  ${EndIf}
  ; Exact target/version + fresh ready receipt + live process identity required.
  ; Unknown, old or missing receipts keep this page open instead of fake success.
  nsExec::ExecToStack /TIMEOUT=5000 '"$PLUGINSDIR\naumi-maintenance-node.exe" "$PLUGINSDIR\installer-relaunch.cjs" "check" "$PLUGINSDIR\update-launch.json"'
  Pop $R9
  Pop $R8
  ${If} $R9 == 0
    ${NSD_KillTimer} NaumiUpdatePoll
    StrCpy $NaumiUpdateLaunchPending "0"
    Call NaumiNext
    Return
  ${EndIf}
  IntOp $NaumiUpdateAttempts $NaumiUpdateAttempts + 1
  ${If} $NaumiUpdateAttempts >= 20
    StrCpy $NaumiUpdateLaunchPending "0"
    ${NSD_Anim_Stop} $NaumiMotion
    ${NSD_SetText} $NaumiHeadingText "更新已安装"
    ${NSD_SetText} $NaumiStatusText "Naumi 尚未就绪。你可以重新打开应用，无需再次安装。"
    EnableWindow $NaumiUpdateRetry 1
  ${EndIf}
FunctionEnd
