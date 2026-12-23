@echo off
setlocal
cd /d "%~dp0"
py -3 -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
if not errorlevel 1 (
  py -3 server.py
  goto done
)
python -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
if not errorlevel 1 (
  python server.py
  goto done
)
for /d %%P in ("%USERPROFILE%\AppData\Local\Programs\Python\Python3*") do (
  if exist "%%P\python.exe" (
    "%%P\python.exe" -c "import sqlite3, sys; sys.exit(sys.version_info < (3, 10))" >nul 2>nul
    if not errorlevel 1 (
      "%%P\python.exe" server.py
      goto done
    )
  )
)
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "(Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*' | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation"`) do (
  if exist "%%P\dependencies\python\python.exe" (
    "%%P\dependencies\python\python.exe" server.py
    goto done
  )
)
echo Install Python 3.10 or later and run Start.cmd again.
:done
pause

