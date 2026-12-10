@echo off
cd /d "%~dp0"
title KLIP STUDIO - Inicio
color 0A

echo ============================================
echo    KLIP STUDIO  -  Inicio Automatico
echo ============================================
echo.

where node >nul 2>&1
if errorlevel 1 goto NONODE

if not exist node_modules goto INSTALL
echo [OK] Dependencias ya instaladas.
goto START

:INSTALL
echo [INFO] Primera ejecucion: instalando dependencias...
echo.
call npm install
if errorlevel 1 (
  echo.
  echo [ERROR] Fallo "npm install".
  echo Revisa tu conexion a internet e intenta de nuevo.
  pause
  exit /b 1
)
echo.
echo [OK] Dependencias instaladas.

:START
echo.
echo [INFO] Iniciando servidor KLIP STUDIO...
echo.
echo     En esta PC:      http://localhost:3000
echo     En tu red WiFi:  http://TU_IP:3000   (mira el comando "ipconfig")
echo.
echo     Deja esta ventana abierta. Ctrl+C para detener.
echo.
node src\server.js
echo.
echo [AVISO] El servidor se detuvo.
pause
exit /b 0

:NONODE
echo [ERROR] Node.js no esta instalado o no esta en el PATH.
echo.
echo Instala Node.js (version LTS) desde: https://nodejs.org/
echo Cierra esta ventana, abre otra y vuelve a ejecutar start.bat
echo.
pause
exit /b 1
