@echo off
setlocal
title EliSecureChat
cd /d "%~dp0"
echo.
echo   1. Start (web app, server, admin)
echo   2. Stop
echo   3. Exit
echo.
set /p choice="Choose 1-3: "
if "%choice%"=="1" goto start
if "%choice%"=="2" goto stop
exit /b

:start
start "EliSecureChat" cmd /k "npm run dev"
echo.
echo   Chat app:  http://localhost:5173
echo   Admin:     http://localhost:5174  (the login is printed in the server window)
pause
exit /b

:stop
rem Stops only what is listening on this app's own ports. Other Node.js programs keep running.
for %%P in (3000 5173 5174) do (
  for /f "tokens=5" %%I in ('netstat -ano ^| findstr /r /c:":%%P .*LISTENING"') do taskkill /f /t /pid %%I >nul 2>&1
)
echo Stopped.
pause
exit /b
