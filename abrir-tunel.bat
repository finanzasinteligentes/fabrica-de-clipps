@echo off
cd /d "%~dp0"
title KLIP STUDIO - Tunel Publico
color 0B

set "CF=%~dp0data\bin\cloudflared.exe"

if not exist "%CF%" (
  echo [INFO] Descargando cloudflared por primera vez...
  powershell -NoProfile -Command "New-Item -ItemType Directory -Force -Path '%~dp0data\bin' ^| Out-Null; Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile '%CF%' -UseBasicParsing"
  if not exist "%CF%" (
    echo [ERROR] No se pudo descargar cloudflared. Revisa tu conexion a internet.
    pause
    exit /b 1
  )
)

echo.
echo ============================================================
echo   TUNEL PUBLICO  -  KLIP STUDIO
echo ============================================================
echo   IMPORTANTE: el servidor (start.bat) debe estar corriendo
echo   en otra ventana antes de usar este tunel.
echo.
echo   Busca en la salida de abajo una linea como:
echo       https://algo-aleatorio.trycloudflare.com
echo   ESA es tu URL publica para abrir desde cualquier lugar.
echo.
echo   Manten esta ventana ABIERTA mientras la uses.
echo   (Cada vez que la cierres y relances, la URL cambia)
echo ============================================================
echo.

"%CF%" tunnel --url http://localhost:3000 --no-autoupdate

echo.
echo [AVISO] El tunel se cerro. Si quieres volver a abrirlo, ejecuta abrir-tunel.bat.
pause
