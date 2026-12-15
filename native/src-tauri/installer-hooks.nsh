; Up to v0.5.4 this app was called Shelf, and Windows treats a new name as a different app. When Shelf is installed,
; TaleVault takes over from it: its launch at login and desktop shortcut carry over, then Shelf is uninstalled.
; The server address, sign-in and downloads stay, as both use the same data folder (tauri.windows.conf.json).
!define SHELF_UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\Shelf"
!define RUN_AT_LOGIN "Software\Microsoft\Windows\CurrentVersion\Run"

!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $R0 HKCU "${SHELF_UNINSTALL}" "MainBinaryName"
  ; Only this project's Shelf, not some other app of that name.
  ${If} $R0 == "shelf-app.exe"
    ReadRegStr $R1 HKCU "${SHELF_UNINSTALL}" "UninstallString"
    ReadRegStr $R2 HKCU "${RUN_AT_LOGIN}" "Shelf"
    StrCpy $R3 0
    ${If} ${FileExists} "$DESKTOP\Shelf.lnk"
      StrCpy $R3 1
    ${EndIf}

    ; Silent, and without /DELETEAPPDATA, so the shared data folder is kept.
    ExecWait '$R1 /S'

    ; An update (/UPDATE) normally leaves shortcuts alone, but TaleVault has none yet.
    StrCpy $R4 $UpdateMode
    StrCpy $UpdateMode 0
    Call CreateOrUpdateStartMenuShortcut
    ${If} $R3 = 1
      Call CreateOrUpdateDesktopShortcut
    ${EndIf}
    StrCpy $UpdateMode $R4

    ${If} $R2 != ""
      WriteRegStr HKCU "${RUN_AT_LOGIN}" "${PRODUCTNAME}" '"$INSTDIR\${MAINBINARYNAME}.exe" --minimized'
    ${EndIf}
  ${EndIf}
!macroend
