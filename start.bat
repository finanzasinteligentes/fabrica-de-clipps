@echo off
cd /d "%~dp0"

title KLIP STUDIO - Inicio Automatico

:: 1. Instalar dependencias si no existen
if not exist node_modules (
  echo.
  echo [INFO] Primera ejecucion: instalando dependencias...
  echo.
  echo Ejecutando: npm install
  npm install 2>nul
  echo.
  if errorlevel 1 (
    echo [AVISO] npm install termino con errores.
    echo Revisar la consola de arriba o ejecutar: npm install
  ) else (
    echo [OK] Dependencias instaladas.
  )
) else (
  echo.
  echo [OK] Dependencias ya instaladas (node_modules existe).
)

:: 5. Aprobar scripts necesarios (npm 11)
echo.
echo [INFO] Aprobando scripts de npm necesarios...
npm install-scripts approve ffmpeg-static 2>nul
npm install-scripts approve onnxruntime-node 2>nul

:: 6. Iniciar servidor
echo.
echo [INFO] Iniciando servidor KLIP STUDIO...
node src\server.js
if %errorlevel% neq 0 (
  echo.
  echo [ERROR] El servidor no pudo iniciar.
  echo Revisar server.log y server.err.log
  pause
) else (
  echo.
  echo Servidor listo en: http://localhost:3000
  echo Accede desde tu red local: http://TU_IP:3000
  echo.
  pause
)