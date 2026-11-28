@echo off
setlocal
cd /d "%~dp0"
echo Motor Monitor
echo Panel de Motor Monitor en http://127.0.0.1:8765/panel-telegram/
echo Pulsa Ctrl+C en esta ventana para detener el servidor.
echo.
where python >nul 2>&1
if errorlevel 1 (
  py -3 server.py --abrir
) else (
  python server.py --abrir
)
if errorlevel 1 pause
