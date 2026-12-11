# 🎬 Klip Studio

Convierte **cualquier enlace** (YouTube, TikTok, Instagram, Twitch, X, Facebook, Vimeo…) en clips verticales listos para publicar:

- ✅ Descarga automática del video (yt-dlp)
- ✅ Transcripción con **timestamps por palabra** (Whisper en la nube)
- ✅ Selección de los mejores momentos con **IA** (DeepSeek / OpenAI / Gemini)
- ✅ **Cortes exactos al habla**: el clip empieza y termina en límites reales de palabra/frase (nunca a mitad de palabra)
- ✅ **Layout automático estilo Klap**: cámara + contenido (split), recorte facial o fondo desenfocado según el video
- ✅ **Hook en pantalla** al inicio de cada clip
- ✅ 3 estilos de subtítulos animados (clásico, caja, neón)
- ✅ Recorte **9:16** con seguimiento de rostro
- ✅ Subtítulos **palabra por palabra** animados y con emojis
- ✅ Música de fondo opcional
- ✅ **Pack SEO completo** por clip: 3 títulos, descripción, hashtags y etiquetas en 4 bloques
- ✅ **Re-render** sin volver a descargar ni transcribir
- ✅ Descarga individual o todo en ZIP

---

## 1. Requisitos

- **Windows / macOS / Linux** con **Node.js 20+**
- Una clave de **transcripción** (obligatoria): OpenAI Whisper o Groq
- Opcional: una clave de **IA** para elegir clips y escribir el SEO (sin ella funciona en modo local por reglas)

No necesitas instalar FFmpeg ni yt-dlp: el proyecto los descarga solo.

---

## 2. Instalación

```bash
cd D:\klip-app
npm install
copy .env.example .env
```

Edita el archivo `.env` y rellena:

```env
# Transcripción + IA: una sola clave gratuita de Groq sirve para todo
# https://console.groq.com/keys
ASR_BASE_URL=https://api.groq.com/openai/v1
ASR_MODEL=whisper-large-v3
ASR_API_KEY=gsk_tu_clave
ASR_LANGUAGE=es

LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_MODEL=openai/gpt-oss-120b
LLM_API_KEY=gsk_tu_clave
```

> Alternativas de IA: DeepSeek (`deepseek-chat`), OpenAI (`gpt-4o-mini`) o Gemini (`gemini-2.0-flash`), todas compatibles con el mismo código.

```env
# Video largo: controla cuántos caracteres de transcripción se envían a la IA
LLM_MAX_TRANSCRIPT_CHARS=16000
```

> Si `npm install` avisa de *install scripts* bloqueados (npm 11), ejecuta:
> `npm install-scripts approve ffmpeg-static`

Comprueba que todo está listo:

```bash
npm run doctor
```

---

## 3. Arrancar

```bash
npm start
```

Abre **http://localhost:3000**, pega un enlace y pulsa **Generar clips**.

El primer trabajo descarga yt-dlp automáticamente (solo una vez).

---

## 4. Qué hace con cada video

1. Descarga el video en calidad hasta 1080p.
2. Extrae el audio y lo transcribe con tiempos exactos por palabra.
3. La IA lee la transcripción y elige los momentos con mejor gancho/cierre.
4. Ajusta los cortes a límites reales de palabra/frase (inicio y cierre exactos, sin silencios muertos).
5. Por cada clip:
   - elige el layout automáticamente:
     - **split** (cámara + contenido) cuando detecta una webcam pequeña en una esquina, como en clases o screencasts,
     - **face** cuando el rostro ocupa la escena,
     - **blur** (fondo desenfocado) para videos horizontales sin rostro,
     - **crop** para formatos parecidos al objetivo,
   - quema el **hook** al inicio y subtítulos animados con la palabra activa resaltada,
   - normaliza el audio y mezcla la música si la añades,
   - genera miniatura.
6. Redacta el pack SEO: 3 títulos, descripción con CTA y hashtags, y etiquetas en 4 bloques (identidad, protagonistas, conflicto, formato).

En los resultados puedes pulsar **↻ Re-render** para cambiar encuadre o estilo de subtítulos sin volver a descargar ni transcribir.

---

## 5. Estructura

```
src/
  server.js            servidor Express + interfaz
  config.js            lectura de .env
  routes/api.js        API REST (trabajos, música, ZIP)
  services/
    downloader.js      yt-dlp + metadatos
    transcriber.js     audio -> texto con palabras
    analyzer.js        IA de clips + fallback local + normalización SEO
    facetrack.js       detección de rostro -> plan de recorte
    captions.js        generador de subtítulos ASS animados
    renderer.js        FFmpeg: corte, encuadre, audio, miniatura, pack SEO
    jobs.js            cola de trabajos + persistencia
public/                interfaz web
scripts/
  doctor.js            diagnostico del entorno
  smoke.js             prueba de render sin APIs
data/                  videos, clips y trabajos (se crea solo)
```

---

## 6. Solución de problemas

| Problema | Solución |
|---|---|
| `Falta la clave de transcripción` | Configura `ASR_API_KEY` en `.env` y reinicia |
| YouTube pide iniciar sesión | Actualiza yt-dlp (borra `data/bin/yt-dlp.exe` y reintenta) |
| Clips sin subtítulos | Ejecuta `npm run doctor` y revisa libass |
| La IA no responde | Revisa `LLM_BASE_URL`, `LLM_MODEL` y saldo de la cuenta |
| Todo va lento | Baja el nº de clips o usa videos de menor duración |
| **Límite de tokens/cuota (429): ningún video termina** | Dos redes de seguridad ya activas: (1) la IA cae al respaldo `LLM_FALLBACK_*` y luego a selección local — el trabajo nunca se pierde; (2) la transcripción reintenta poco y el bloque sin cuota se transcribe **en local** (`ASR_LOCAL_FALLBACK=true`). Para no depender de una sola cuota, usa **FreeLLMAPI**: instala https://github.com/tashfeenahmed/freellmapi (app de escritorio o Docker, puerto 3001), agrega tus claves gratis de Groq/Gemini/etc. en su panel y en Klip Studio (⚙️ APIs) elige el proveedor **FreeLLMAPI** pegando su clave unificada `freellmapi-...`. O déjala de respaldo en `.env`: `LLM_FALLBACK_BASE_URL=http://localhost:3001/v1`, `LLM_FALLBACK_MODEL=auto`, `LLM_FALLBACK_API_KEY=freellmapi-...`. La clave de FreeLLMAPI es **solo para la IA de clips**, no para Whisper: la transcripción se queda en Groq o en local. |

---

## 7. Aviso

Usa solo contenido propio o con derechos para republicarlo. Respeta los términos de cada plataforma.

---

## 8. Acceso publico y Blogger

### Tunel publico (Cloudflare Tunnel, gratis)
1. Deja el servidor corriendo con start.bat.
2. Ejecuta brir-tunel.bat (descarga cloudflared la primera vez).
3. Copia la URL que aparece: https://algo-aleatorio.trycloudflare.com.
4. Esa URL abre la app desde cualquier lugar (Android, otra PC, etc.).

> La URL del tunel rapido CAMBIA cada vez que lo reinicias. Para una URL fija
> necesitas una cuenta de Cloudflare + un dominio (tunel con nombre).

### Montarlo en Blogger con publicidad
Blogger SOLO sirve paginas estaticas: NO puede ejecutar esta app
(Node + FFmpeg + IA). La forma correcta es separar:
- La APP corre en tu PC/servidor y se publica con el tunel o un VPS.
- En Blogger creas las paginas con contenido + anuncios (AdSense) y un boton
  que enlaza a la URL publica de la app.

Para monetizar en serio se recomienda un dominio propio y un VPS (~5-10 USD/mes)
que mantenga la app 24/7.