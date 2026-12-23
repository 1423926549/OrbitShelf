!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --remove-check-task' $0
    ${If} $0 != 0
      DetailPrint "Orbit could not remove its scheduled update check."
    ${EndIf}
  ${EndIf}
!macroend
