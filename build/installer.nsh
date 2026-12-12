; Tansu Island (Atoll) adds Claude Code / Codex hooks when asked to. Removing
; Tansu (not updating it) removes them too, as Atoll's own uninstaller does.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    IfFileExists "$INSTDIR\resources\island\DynamicIsland.exe" 0 +2
      ExecWait '"$INSTDIR\resources\island\DynamicIsland.exe" --uninstall'
  ${endIf}
!macroend
