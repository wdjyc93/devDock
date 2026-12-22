Unicode True

!include "MUI2.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "0.2.19"
!endif
!ifndef BIN_PATH
  !define BIN_PATH "..\..\bin\devdock-windows-amd64.exe"
!endif
!ifndef ICON_PATH
  !define ICON_PATH "..\..\cmd\devdock\devdock.ico"
!endif
!ifndef OUT_PATH
  !define OUT_PATH "..\..\bin\setup-devdock-amd64.exe"
!endif

!define APP_NAME "DevDock"
!define APP_EXE "DevDock.exe"
!define APP_PUBLISHER "DevDock"
!define APP_URL "https://github.com/wdjyc93/devDock"
!define UNINST_REG_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\DevDock"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_PATH}"
InstallDir "$LOCALAPPDATA\Programs\DevDock"
InstallDirRegKey HKCU "Software\DevDock" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

!define MUI_ICON "${ICON_PATH}"
!define MUI_UNICON "${ICON_PATH}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "安装完成后立即启动 DevDock"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "DevDock 主程序 (必选)" SecCore
  SectionIn RO
  SetOutPath "$INSTDIR"

  ; Close any running DevDock instance except this installer process itself
  ; (prevents self-termination if the installer file was ever renamed to DevDock.exe).
  System::Call 'kernel32::GetCurrentProcessId()i.r0'
  nsExec::ExecToLog 'taskkill /F /FI "IMAGENAME eq ${APP_EXE}" /FI "PID ne $0"'
  Sleep 500

  File "/oname=${APP_EXE}" "${BIN_PATH}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "Software\DevDock" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "URLInfoAbout" "${APP_URL}"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST_REG_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "${UNINST_REG_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_REG_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINST_REG_KEY}" "EstimatedSize" 35000
SectionEnd

Section "桌面快捷方式" SecDesktop
  SetOutPath "$INSTDIR"
  CreateShortCut "$DESKTOP\DevDock.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 "" "" "DevDock 开发者一体化工作台"
SectionEnd

Section "开始菜单快捷方式" SecStartMenu
  SetOutPath "$INSTDIR"
  CreateShortCut "$SMPROGRAMS\DevDock.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 "" "" "DevDock 开发者一体化工作台"
SectionEnd

Section /o "右键菜单「使用 DevDock 打开」" SecContextMenu
  WriteRegStr HKCU "Software\Classes\*\shell\DevDock" "" "使用 DevDock 打开"
  WriteRegStr HKCU "Software\Classes\*\shell\DevDock" "Icon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "Software\Classes\*\shell\DevDock\command" "" '"$INSTDIR\${APP_EXE}" "%1"'
SectionEnd

LangString DESC_SecCore ${LANG_SIMPCHINESE} "安装 DevDock 桌面工作台核心程序与卸载入口。"
LangString DESC_SecDesktop ${LANG_SIMPCHINESE} "在桌面创建 DevDock 快捷方式。"
LangString DESC_SecStartMenu ${LANG_SIMPCHINESE} "在开始菜单创建 DevDock 快捷方式，支持 Win 键搜索直达。"
LangString DESC_SecContextMenu ${LANG_SIMPCHINESE} "在文件资源管理器右键菜单添加「使用 DevDock 打开」。"

LangString DESC_SecCore ${LANG_ENGLISH} "Install DevDock desktop workbench core binary and uninstaller."
LangString DESC_SecDesktop ${LANG_ENGLISH} "Create a Desktop shortcut for DevDock."
LangString DESC_SecStartMenu ${LANG_ENGLISH} "Create a Start Menu shortcut for DevDock."
LangString DESC_SecContextMenu ${LANG_ENGLISH} "Add 'Open with DevDock' to Explorer file context menu."

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecCore} $(DESC_SecCore)
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} $(DESC_SecDesktop)
  !insertmacro MUI_DESCRIPTION_TEXT ${SecStartMenu} $(DESC_SecStartMenu)
  !insertmacro MUI_DESCRIPTION_TEXT ${SecContextMenu} $(DESC_SecContextMenu)
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /F /IM ${APP_EXE}'
  Sleep 300

  Delete "$DESKTOP\DevDock.lnk"
  Delete "$SMPROGRAMS\DevDock.lnk"
  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\${APP_EXE}.old"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "${UNINST_REG_KEY}"
  DeleteRegKey HKCU "Software\Classes\*\shell\DevDock"
  DeleteRegKey HKCU "Software\DevDock"
SectionEnd
