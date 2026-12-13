; Hooks that Tauri's NSIS installer template includes (bundle.windows.nsis.installerHooks).

; Removing Gomfeed from Windows "Installed apps" counts one anonymous uninstall, when the user left
; install statistics on. The app itself decides: it reads its saved choice and its install id, gives up
; after 5 seconds and always exits 0, so the uninstaller never waits long or fails on it. An app update
; runs this uninstaller with /UPDATE, which is not a removal, so it sends nothing.
;
; This hook runs before the template's own "Gomfeed is running, close it?" check, where Cancel stops the
; removal. So the same check runs here first: a cancelled removal is never counted, and the template's
; check then finds nothing left running.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    nsExec::Exec '"$INSTDIR\${MAINBINARYNAME}.exe" --report-uninstall windows_uninstaller'
    Pop $0
  ${EndIf}
!macroend
