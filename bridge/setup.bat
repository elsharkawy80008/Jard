@echo off
cd /d "%~dp0"
echo Installing fingerprint bridge (first time only)...
where py >nul 2>nul && (set PY=py) || (set PY=python)
%PY% --version || (echo Please install Python from python.org and tick "Add python.exe to PATH" & pause & exit /b 1)
%PY% -m pip install --upgrade pip
%PY% -m pip install pyzk firebase-admin
echo.
echo Done. Now double-click run.bat
pause
