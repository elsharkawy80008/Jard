@echo off
chcp 65001 >nul
title ZK Bridge - Elsharkawy HR
cd /d "%~dp0"
where py >nul 2>nul && (set PY=py) || (set PY=python)
:loop
%PY% zk_bridge.py
echo Bridge stopped, restarting in 60 seconds...
timeout /t 60 >nul
goto loop
