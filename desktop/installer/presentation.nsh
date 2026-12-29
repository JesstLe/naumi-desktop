!ifndef NAUMI_PRESENTATION_INCLUDED
!define NAUMI_PRESENTATION_INCLUDED
!include MUI2.nsh
!include nsDialogs.nsh
!include FileFunc.nsh
; Generated from the final staged payload by build-desktop.mjs. Native fixtures
; use the same pinned-layout fallback when no staged runtime exists.
!if /FileExists "${NAUMI_WIZARD_DIR}\..\..\runtime\installer-path-budget.nsh"
  !include "${NAUMI_WIZARD_DIR}\..\..\runtime\installer-path-budget.nsh"
!endif
!define /IfNDef NAUMI_MAX_INSTALLDIR_CHARS 66
!define /IfNDef MUI_ICON "${NAUMI_WIZARD_DIR}\..\app\assets\naumi.ico"
!define /IfNDef MUI_UNICON "${NAUMI_WIZARD_DIR}\..\app\assets\naumi.ico"
!define MUI_BGCOLOR FFFFFF
!define MUI_TEXTCOLOR 1D1D1F
!define MUI_INSTFILESPAGE_COLORS "1D1D1F FFFFFF"
!define MUI_INSTFILESPAGE_PROGRESSBAR smooth
ShowInstDetails nevershow
ShowUninstDetails nevershow
BrandingText "Naumi ${VERSION}"
XPStyle on
!insertmacro MUI_INSTFILESPAGE_INTERFACE
Var NaumiDpi
Var NaumiPage
Var NaumiMotion
Var NaumiMotionReadyEvent
Var NaumiAnimate
Var NaumiHeadingText
Var NaumiStatusText
!ifndef BUILD_UNINSTALLER
Var NaumiPathField
Var NaumiRunCheck
Var NaumiCandidatePath
!endif
Var NaumiAction
Var NaumiCanonicalTarget

!macro NaumiHideChrome ID
  GetDlgItem $0 $HWNDPARENT ${ID}
  ShowWindow $0 ${SW_HIDE}
!macroend
!macro NaumiScale X Y W H
  IntOp $R4 ${X} * $NaumiDpi
  IntOp $R4 $R4 / 96
  IntOp $R5 ${Y} * $NaumiDpi
  IntOp $R5 $R5 / 96
  IntOp $R6 ${W} * $NaumiDpi
  IntOp $R6 $R6 / 96
  IntOp $R7 ${H} * $NaumiDpi
  IntOp $R7 $R7 / 96
!macroend
!macro NaumiWindowSize
  !insertmacro NaumiHideChrome 1034
  !insertmacro NaumiHideChrome 1035
  !insertmacro NaumiHideChrome 1036
  !insertmacro NaumiHideChrome 1037
  !insertmacro NaumiHideChrome 1038
  !insertmacro NaumiHideChrome 1039
  !insertmacro NaumiHideChrome 1028
  !insertmacro NaumiHideChrome 1256
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i .r0'
  StrCpy $NaumiDpi $0
  ${If} $NaumiDpi < 96
    StrCpy $NaumiDpi 96
  ${EndIf}
  !insertmacro NaumiScale 0 0 820 520
  ; Remove the caption and dialog edge, but keep the system menu and minimize command.
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -16) i .r0'
  IntOp $0 $0 & 0xFF3FFFFF
  System::Call 'user32::SetWindowLongW(p $HWNDPARENT, i -16, i r0)'
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -20) i .r0'
  IntOp $0 $0 & 0xFFFFFEFF
  System::Call 'user32::SetWindowLongW(p $HWNDPARENT, i -20, i r0)'
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i 0, i 0, i $R6, i $R7, i 38)'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 33, *i 2, i 4)'
!macroend
!macro NaumiText X Y W H TEXT SIZE WEIGHT COLOR STYLE
  !insertmacro NaumiScale ${X} ${Y} ${W} ${H}
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "${TEXT}", i ${STYLE}, i $R4, i $R5, i $R6, i $R7, p $NaumiPage, p 0, p 0, p 0) p .r0'
  SetCtlColors $0 "${COLOR}" "FFFFFF"
  CreateFont $1 "Microsoft YaHei UI" ${SIZE} ${WEIGHT}
  SendMessage $0 ${WM_SETFONT} $1 1
!macroend
!macro NaumiLabel X Y W H TEXT SIZE WEIGHT COLOR
  !insertmacro NaumiText ${X} ${Y} ${W} ${H} "${TEXT}" ${SIZE} ${WEIGHT} ${COLOR} 0x50000080
!macroend

!macro NaumiHeader SECTION
  InitPluginsDir
  File /oname=$PLUGINSDIR\logo.bmp "${NAUMI_WIZARD_DIR}\assets\logo.bmp"
  !insertmacro NaumiScale 42 32 32 32
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "Naumi", i 0x5000000E, i $R4, i $R5, i $R6, i $R7, p $NaumiPage, p 0, p 0, p 0) p .r2'
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\logo.bmp", i 0, i $R6, i $R7, i 0x10) p .r0'
  SendMessage $2 ${STM_SETIMAGE} 0 $0
  !insertmacro NaumiLabel 84 34 70 30 "Naumi" 14 600 1D1D1F
  !insertmacro NaumiLabel 161 38 238 24 "${SECTION}   v${VERSION}" 10 400 6E6E73
!macroend

!macro NaumiHeading TITLE DESCRIPTION
  !insertmacro NaumiText 154 108 512 46 "${TITLE}" 21 600 1D1D1F 0x50000081
  !insertmacro NaumiText 154 160 512 48 "${DESCRIPTION}" 11 400 606169 0x50000081
!macroend

!macro NaumiStatus TITLE DESCRIPTION
  !insertmacro NaumiText 154 242 512 46 "${TITLE}" 20 600 1D1D1F 0x50000081
  StrCpy $NaumiHeadingText $0
  !insertmacro NaumiText 154 294 512 60 "${DESCRIPTION}" 11 400 606169 0x50000081
  StrCpy $NaumiStatusText $0
!macroend

!define NAUMI_MOTION_DIR "${NAUMI_WIZARD_DIR}\..\..\runtime\installer-web"
!macro NaumiMotion ASSET LOOPS STILL
  StrCpy $NaumiMotion 0
  System::Call 'user32::SystemParametersInfoW(i 0x1042, i 0, *i .r1, i 0)'
  StrCpy $NaumiAnimate $1
  !if /FileExists "${NAUMI_MOTION_DIR}\${ASSET}.avi"
  InitPluginsDir
  IfFileExists "$PLUGINSDIR\${ASSET}.avi" +2
    File /oname=$PLUGINSDIR\${ASSET}.avi "${NAUMI_MOTION_DIR}\${ASSET}.avi"
  !insertmacro NaumiScale 338 84 144 144
  System::Call 'user32::CreateWindowExW(i 0, w "SysAnimate32", w "", i 0x50000001, i $R4, i $R5, i $R6, i $R7, p $NaumiPage, p 0, p 0, p 0) p .r2'
  StrCpy $NaumiMotion $2
  SendMessage $NaumiMotion ${ACM_OPEN} 0 "STR:$PLUGINSDIR\${ASSET}.avi" $0
  ${If} $0 == 0
    StrCpy $NaumiMotion 0
  ${ElseIf} $NaumiAnimate == 1
    ${NSD_Anim_PlayLoops} $NaumiMotion ${LOOPS}
  ${Else}
    SendMessage $NaumiMotion ${ACM_PLAY} 1 ${STILL}
  ${EndIf}
  !endif
!macroend

!macro NaumiShell PREFIX SECTION
  !insertmacro NaumiWindowSize
  System::Call 'user32::GetSystemMenu(p $HWNDPARENT, i 0) p .r0'
  System::Call 'user32::EnableMenuItem(p r0, i 0xF060, i 0)'
  System::Call 'user32::DrawMenuBar(p $HWNDPARENT)'
  nsDialogs::Create 1044
  Pop $NaumiPage
  !insertmacro NaumiScale 0 0 820 520
  System::Call 'user32::SetWindowPos(p $NaumiPage, p 0, i 0, i 0, i $R6, i $R7, i 4)'
  SetCtlColors $NaumiPage "1D1D1F" "FFFFFF"
  SetCtlColors $HWNDPARENT "1D1D1F" "FFFFFF"
  GetDlgItem $0 $HWNDPARENT 1
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 2
  EnableWindow $0 1
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 3
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 1034
  ShowWindow $0 ${SW_HIDE}
  InitPluginsDir
  !insertmacro NaumiHeader "${SECTION}"
  !insertmacro NaumiScale 399 0 290 84
  ${NSD_CreateLabel} $R4 $R5 $R6 $R7 ""
  Pop $0
  SetCtlColors $0 "FFFFFF" "FFFFFF"
  ${NSD_OnClick} $0 ${PREFIX}NaumiDrag
  !insertmacro NaumiButton 704 32 32 32 "最小化" action-minimize ${PREFIX}NaumiMinimize
  !insertmacro NaumiButton 746 32 32 32 "关闭窗口" action-dismiss ${PREFIX}NaumiCancel
  !insertmacro NaumiScale 154 365 512 1
  ${NSD_CreateLabel} $R4 $R5 $R6 $R7 ""
  Pop $0
  SetCtlColors $0 "E8E8ED" "E8E8ED"
!macroend

!macro NaumiDeferReveal
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -20) i .r0'
  IntOp $0 $0 | 0x00080000
  System::Call 'user32::SetWindowLongW(p $HWNDPARENT, i -20, i r0)'
  System::Call 'user32::SetLayeredWindowAttributes(p $HWNDPARENT, i 0, i 0, i 2)'
!macroend

!macro NaumiRevealFallback
  ${If} $NaumiMotion != ""
  ${AndIf} $NaumiMotion != "0"
    ShowWindow $NaumiMotion ${SW_SHOW}
  ${EndIf}
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -20) i .r0'
  IntOp $1 $0 & 0x00080000
  ${If} $1 != 0
    System::Call 'user32::SetLayeredWindowAttributes(p $HWNDPARENT, i 0, i 255, i 2)'
    IntOp $0 $0 & 0xFFF7FFFF
    System::Call 'user32::SetWindowLongW(p $HWNDPARENT, i -20, i r0)'
    System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i 0, i 0, i 0, i 0, i 0x0037)'
    System::Call 'user32::RedrawWindow(p $HWNDPARENT, p 0, p 0, i 0x0185)'
  ${EndIf}
!macroend

!macro NaumiWaitMotionReady
  ${If} $NaumiMotionReadyEvent != ""
  ${AndIf} $NaumiMotionReadyEvent != "0"
    System::Call 'kernel32::WaitForSingleObject(p $NaumiMotionReadyEvent, i 2600) i .r0'
    System::Call 'kernel32::CloseHandle(p $NaumiMotionReadyEvent)'
    StrCpy $NaumiMotionReadyEvent 0
    ; Safety net if the motion child never signaled or crashed before revealing.
    ${If} $0 != 0
      !insertmacro NaumiRevealFallback
    ${EndIf}
  ${EndIf}
!macroend

!macro NaumiInteractive MODE
  StrCpy $NaumiMotionReadyEvent 0
  !if /FileExists "${NAUMI_MOTION_DIR}\NaumiMotion.exe"
    ${IfNot} ${Silent}
      File /oname=$PLUGINSDIR\NaumiMotion.exe "${NAUMI_MOTION_DIR}\NaumiMotion.exe"
      File /oname=$PLUGINSDIR\Microsoft.Web.WebView2.Core.dll "${NAUMI_MOTION_DIR}\Microsoft.Web.WebView2.Core.dll"
      File /oname=$PLUGINSDIR\WebView2Loader.dll "${NAUMI_MOTION_DIR}\WebView2Loader.dll"
      File /oname=$PLUGINSDIR\WebView2-LICENSE.txt "${NAUMI_MOTION_DIR}\LICENSE.txt"
      ; Avoid flashing the native spinner while WebView2 renders frame 1.
      ${If} $NaumiMotion != ""
      ${AndIf} $NaumiMotion != "0"
        ShowWindow $NaumiMotion ${SW_HIDE}
      ${EndIf}
      !if "${MODE}" == "update"
        !insertmacro NaumiDeferReveal
      !endif
      System::Call 'kernel32::GetCurrentProcessId() i .r0'
      System::Call 'kernel32::CreateEventW(p 0, i 1, i 0, w "Local\NaumiMotionReady-$0") p .r1'
      StrCpy $NaumiMotionReadyEvent $1
      ; The child only paints this page. Keep the native indicator if WebView2 is unavailable.
      Exec '"$PLUGINSDIR\NaumiMotion.exe" $NaumiPage $0 ${MODE}'
      ClearErrors
    ${EndIf}
  !endif
!macroend

!macro NaumiButton X Y W H TEXT ASSET CALLBACK
  File /oname=$PLUGINSDIR\${ASSET}.bmp "${NAUMI_WIZARD_DIR}\assets\${ASSET}.bmp"
  !insertmacro NaumiScale ${X} ${Y} ${W} ${H}
  ${NSD_CreateButton} $R4 $R5 $R6 $R7 "${TEXT}"
  Pop $NaumiAction
  ${NSD_AddStyle} $NaumiAction 0x8080
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\${ASSET}.bmp", i 0, i $R6, i $R7, i 0x10) p .r0'
  SendMessage $NaumiAction ${BM_SETIMAGE} 0 $0
  ${NSD_OnClick} $NaumiAction ${CALLBACK}
!macroend

!macro NaumiRemovalHeading LAYOUT TITLE RETAIN DELETE
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${If} ${Errors}
    !insertmacro ${LAYOUT} "${TITLE}" "${RETAIN}"
  ${Else}
    !insertmacro ${LAYOUT} "${TITLE}" "${DELETE}"
  ${EndIf}
  ClearErrors
!macroend

!macro NaumiFunctions PREFIX MODE
Function ${PREFIX}NaumiDrag
  System::Call 'user32::ReleaseCapture()'
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${WM_SYSCOMMAND}, p 0xF012, p 0)'
FunctionEnd
Function ${PREFIX}NaumiMinimize
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${WM_SYSCOMMAND}, p 0xF020, p 0)'
FunctionEnd
Function ${PREFIX}NaumiNext
  SendMessage $HWNDPARENT ${WM_COMMAND} 1 0
FunctionEnd
Function ${PREFIX}NaumiCancel
  SendMessage $HWNDPARENT ${WM_CLOSE} 0 0
FunctionEnd
Function ${PREFIX}NaumiProgressShow
  SetAutoClose true
  SetDetailsPrint none
  !if "${MODE}" == "install"
    !ifdef NAUMI_PRODUCT_ENGINE
      !if /FileExists "${NAUMI_MOTION_DIR}\NaumiMotion.exe"
        ${If} ${isUpdated}
        ${AndIfNot} ${Silent}
          !insertmacro NaumiDeferReveal
        ${EndIf}
      !endif
    !endif
  !endif
  !insertmacro NaumiWindowSize
  !insertmacro NaumiScale 0 0 820 520
  System::Call 'user32::SetWindowPos(p $mui.InstFilesPage, p 0, i 0, i 0, i $R6, i $R7, i 4)'
  StrCpy $NaumiPage $mui.InstFilesPage
  SetCtlColors $HWNDPARENT "1D1D1F" "FFFFFF"
  SetCtlColors $NaumiPage "1D1D1F" "FFFFFF"
  ShowWindow $mui.InstFilesPage.Text ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.ShowLogButton ${SW_HIDE}
  ShowWindow $mui.InstFilesPage.Log ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 1034
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 1
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 2
  ShowWindow $0 ${SW_HIDE}
  GetDlgItem $0 $HWNDPARENT 3
  ShowWindow $0 ${SW_HIDE}
  !insertmacro NaumiMotion orbit -1 0
  ${If} $NaumiMotion != 0
    ShowWindow $mui.InstFilesPage.ProgressBar ${SW_HIDE}
  ${EndIf}
  !insertmacro NaumiScale 234 152 352 8
  System::Call 'user32::SetWindowPos(p $mui.InstFilesPage.ProgressBar, p 0, i $R4, i $R5, i $R6, i $R7, i 4)'
  System::Call 'uxtheme::SetWindowTheme(p $mui.InstFilesPage.ProgressBar, w "", w "")'
  SendMessage $mui.InstFilesPage.ProgressBar ${PBM_SETBARCOLOR} 0 0xE56D00
  SendMessage $mui.InstFilesPage.ProgressBar ${PBM_SETBKCOLOR} 0 0xF3EFEB
  !if "${MODE}" == "install"
    !ifdef NAUMI_PRODUCT_ENGINE
      ${If} ${isUpdated}
        !insertmacro NaumiHeader "软件更新"
        !insertmacro NaumiStatus "正在更新 Naumi" "更新完成后，Naumi 会自动重新打开。"
        ${If} $NaumiMotion == 0
        ${AndIf} $NaumiAnimate == 1
          System::Call 'user32::GetWindowLongW(p $mui.InstFilesPage.ProgressBar, i -16) i .r0'
          IntOp $0 $0 | 8
          System::Call 'user32::SetWindowLongW(p $mui.InstFilesPage.ProgressBar, i -16, i r0)'
          SendMessage $mui.InstFilesPage.ProgressBar 0x40A 1 40
        ${EndIf}
        !insertmacro NaumiInteractive update
        Return
      ${EndIf}
    !endif
    !insertmacro NaumiHeader "安装助理"
    !insertmacro NaumiStatus "正在安装 Naumi" "正在将应用安装到所选位置，请稍候。"
    !insertmacro NaumiInteractive install
  !else
    !insertmacro NaumiHeader "卸载助理"
    !insertmacro NaumiRemovalHeading NaumiStatus "正在卸载 Naumi" "正在移除应用，个人数据将保留。" "正在移除应用和本机应用数据。"
    !insertmacro NaumiInteractive remove
  !endif
FunctionEnd
Function ${PREFIX}NaumiDone
  !if "${MODE}" == "install"
    !ifdef NAUMI_PRODUCT_ENGINE
      ${If} ${isUpdated}
        Call NaumiUpdateDone
        Return
      ${EndIf}
    !endif
  !endif
  !if "${MODE}" == "install"
    !insertmacro NaumiShell "${PREFIX}" "安装助理"
    !insertmacro NaumiStatus "安装完成" "Naumi 已安装到这台电脑，可以开始使用了。"
    !insertmacro NaumiScale 154 396 320 28
    ${NSD_CreateCheckbox} $R4 $R5 $R6 $R7 "完成后打开 Naumi"
    Pop $NaumiRunCheck
    SetCtlColors $NaumiRunCheck "303036" "FFFFFF"
    CreateFont $1 "Microsoft YaHei UI" 10 400
    SendMessage $NaumiRunCheck ${WM_SETFONT} $1 1
    ${NSD_Check} $NaumiRunCheck
  !else
    !insertmacro NaumiShell "${PREFIX}" "卸载助理"
    !insertmacro NaumiRemovalHeading NaumiStatus "卸载完成" "Naumi 已从这台电脑移除，个人数据已保留。" "Naumi 已从这台电脑移除。"
  !endif
  !insertmacro NaumiMotion complete 1 0x00130013
  !insertmacro NaumiButton 506 388 160 44 "完成" action-done ${PREFIX}NaumiNext
  nsDialogs::Show
FunctionEnd
!macroend

!macro NaumiFailure PREFIX EVENT
Function ${PREFIX}${EVENT}
  SetAutoClose false
  ${IfNot} ${Silent}
    !insertmacro NaumiRevealFallback
    System::Call 'user32::FindWindowExW(p $NaumiPage, p 0, p 0, w "Naumi.Motion") p .r0'
    ${If} $0 == 0
      System::Call 'user32::FindWindowExW(p $HWNDPARENT, p 0, p 0, w "Naumi.Motion") p .r0'
    ${EndIf}
    ${If} $0 != 0
      System::Call 'user32::PostMessageW(p $0, i 0x8001, p 3, p 0)'
      ShowWindow $0 ${SW_HIDE}
    ${EndIf}
    ${NSD_Anim_Stop} $NaumiMotion
    ShowWindow $NaumiMotion ${SW_HIDE}
    GetDlgItem $0 $HWNDPARENT 2
    EnableWindow $0 1
    ShowWindow $0 ${SW_SHOW}
    SendMessage $0 ${WM_SETTEXT} 0 "STR:关闭"
    MessageBox MB_OK|MB_ICONEXCLAMATION "操作未完成。请检查磁盘空间和文件占用后重试。"
  ${EndIf}
FunctionEnd
!macroend

; Stack contract: path -> canonical drive-absolute path, or empty on rejection.
; Preserve scratch registers and never create a directory during validation.
!macro NaumiPathFunctions PREFIX
Function ${PREFIX}NaumiCanonicalPath
  Exch $R0
  Push $0
  Push $1
  Push $2
  Push $3
  StrCpy $0 $R0 1 1
  StrCpy $1 $R0 1 2
  ${If} $0 != ":"
  ${OrIf} $1 != "\"
    Goto naumi_path_invalid
  ${EndIf}
  System::Call 'shlwapi::PathGetDriveNumberW(w "$R0")i.r1'
  ${If} $1 < 0
    Goto naumi_path_invalid
  ${EndIf}
  StrLen $3 $R0
  StrCpy $1 2
  naumi_path_chars:
    ${If} $1 >= $3
      Goto naumi_path_resolve
    ${EndIf}
    StrCpy $2 $R0 1 $1
    ${If} $2 == "*"
    ${OrIf} $2 == "?"
    ${OrIf} $2 == "<"
    ${OrIf} $2 == ">"
    ${OrIf} $2 == "|"
    ${OrIf} $2 == "$\""
    ${OrIf} $2 == ":"
      Goto naumi_path_invalid
    ${EndIf}
    IntOp $1 $1 + 1
    Goto naumi_path_chars
  naumi_path_resolve:
  System::Call 'kernel32::GetFullPathNameW(w "$R0",i ${NSIS_MAX_STRLEN},w .r0,p 0)i.r1'
  ${If} $1 == 0
  ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
    Goto naumi_path_invalid
  ${EndIf}
  StrCpy $2 $0 1 1
  StrCpy $3 $0 1 2
  ${If} $2 != ":"
  ${OrIf} $3 != "\"
    Goto naumi_path_invalid
  ${EndIf}
  ; Ignore a trailing separator when checking the final Naumi directory name.
  StrLen $1 $0
  ${If} $1 > 3
    StrCpy $2 $0 1 -1
    ${If} $2 == "\"
      StrCpy $0 $0 -1
    ${EndIf}
  ${EndIf}
  !if "${PREFIX}" == ""
    StrLen $1 $0
    ${If} $1 > ${NAUMI_MAX_INSTALLDIR_CHARS}
      Goto naumi_path_invalid
    ${EndIf}
  !endif
  StrCpy $R0 $0
  Goto naumi_path_return
  naumi_path_invalid:
  StrCpy $R0 ""
  naumi_path_return:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  Exch $R0
FunctionEnd
!macroend

!macro NaumiInstallerFunctions
!insertmacro NaumiPathFunctions ""
!insertmacro NaumiFailure "" ".onInstFailed"
!insertmacro NaumiFunctions "" "install"
Function NaumiBrowse
  nsDialogs::SelectFolderDialog "选择 Naumi 安装位置" "$INSTDIR"
  Pop $0
  ${If} $0 != error
    ${NSD_SetText} $NaumiPathField $0
  ${EndIf}
FunctionEnd
Function NaumiInstall
  !ifdef NAUMI_PRODUCT_ENGINE
    ${If} ${isUpdated}
      Abort
    ${EndIf}
  !endif
  !insertmacro NaumiShell "" "安装助理"
  !insertmacro NaumiHeading "安装 Naumi" "使用默认位置，或选择其他文件夹。"
  !insertmacro NaumiLabel 154 220 510 24 "安装位置" 10 600 303036
  File /oname=$PLUGINSDIR\path.bmp "${NAUMI_WIZARD_DIR}\assets\path.bmp"
  !insertmacro NaumiScale 154 250 414 40
  ${NSD_CreateBitmap} $R4 $R5 $R6 $R7 ""
  Pop $2
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\path.bmp", i 0, i $R6, i $R7, i 0x10) p .r0'
  SendMessage $2 ${STM_SETIMAGE} 0 $0
  !insertmacro NaumiScale 166 260 390 21
  nsDialogs::CreateControl EDIT ${WS_CHILD}|${WS_VISIBLE}|${WS_TABSTOP}|${ES_AUTOHSCROLL} 0 $R4 $R5 $R6 $R7 "$INSTDIR"
  Pop $NaumiPathField
  SetCtlColors $NaumiPathField "1D1D1F" "F5F6F8"
  CreateFont $1 "Microsoft YaHei UI" 10 400
  SendMessage $NaumiPathField ${WM_SETFONT} $1 1
  System::Call 'user32::SetWindowPos(p $2, p 1, i 0, i 0, i 0, i 0, i 19)'
  !insertmacro NaumiButton 582 250 84 40 "更改" action-browse NaumiBrowse
  !insertmacro NaumiButton 406 388 88 44 "取消" action-cancel NaumiCancel
  !insertmacro NaumiButton 506 388 160 44 "安装 Naumi" action-install NaumiNext
  nsDialogs::Show
FunctionEnd
Function NaumiInstallLeave
  ${NSD_GetText} $NaumiPathField $NaumiCandidatePath
  Push $NaumiCandidatePath
  Call NaumiCanonicalPath
  Pop $NaumiCandidatePath
  ${If} $NaumiCandidatePath == ""
    MessageBox MB_OK|MB_ICONEXCLAMATION "安装位置无效或过长，请选择较短的完整本机路径（最多 ${NAUMI_MAX_INSTALLDIR_CHARS} 个字符）。"
    Abort
  ${EndIf}
  ${GetFileName} "$NaumiCandidatePath" $0
  ${If} $0 != "Naumi"
    Push "$NaumiCandidatePath\Naumi"
    Call NaumiCanonicalPath
    Pop $NaumiCandidatePath
  ${EndIf}
  ${If} $NaumiCandidatePath == ""
    MessageBox MB_OK|MB_ICONEXCLAMATION "安装位置无效或过长，请选择较短的完整本机路径（最多 ${NAUMI_MAX_INSTALLDIR_CHARS} 个字符）。"
    Abort
  ${EndIf}
  ; Commit only a checked, nonempty, drive-absolute result. NSIS GetFullPathName
  ; returns empty for a new directory; Win32 GetFullPathNameW does not require it.
  StrCpy $INSTDIR $NaumiCandidatePath
FunctionEnd
Function NaumiDoneLeave
  !ifdef NAUMI_PRODUCT_ENGINE
    ${If} ${isUpdated}
      Return
    ${EndIf}
  !endif
  ${NSD_GetState} $NaumiRunCheck $0
  ${If} $0 == ${BST_CHECKED}
    Call StartApp
  ${EndIf}
FunctionEnd
!macroend

!macro NaumiUninstallPage PREFIX
Function ${PREFIX}NaumiConfirm
  !insertmacro NaumiShell "${PREFIX}" "卸载助理"
  !insertmacro NaumiRemovalHeading NaumiHeading "要卸载 Naumi 吗？" "这会移除应用和快捷方式，个人数据将保留。" "这会移除应用、快捷方式和本机应用数据。此操作无法撤销。"
  !insertmacro NaumiLabel 154 220 510 24 "应用位置" 10 600 303036
  !insertmacro NaumiLabel 154 252 510 70 "$INSTDIR" 10 400 606169
  !insertmacro NaumiButton 406 388 88 44 "取消" action-cancel ${PREFIX}NaumiCancel
  !insertmacro NaumiButton 506 388 160 44 "卸载 Naumi" action-uninstall ${PREFIX}NaumiNext
  nsDialogs::Show
FunctionEnd
!macroend
!macro NaumiUninstallerFunctions
!insertmacro NaumiPathFunctions "un."
!insertmacro NaumiFailure "un." "onUninstFailed"
!insertmacro NaumiFunctions "un." "uninstall"
!insertmacro NaumiUninstallPage "un."
!macroend
!endif
