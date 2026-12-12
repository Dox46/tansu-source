; Tansu Island adds Claude Code / Codex hooks when asked to. Removing
; Tansu (not updating it) removes them too.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    IfFileExists "$INSTDIR\resources\island\DynamicIsland.exe" 0 +2
      ExecWait '"$INSTDIR\resources\island\DynamicIsland.exe" --uninstall'
  ${endIf}
!macroend
