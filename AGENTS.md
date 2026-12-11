# Klip Studio — Memoria del proyecto (AGENTS)

App local en `D:\klip-app` (repo `finanzasinteligentes/fabrica-de-clipps`, rama `main`).
Convierte cualquier enlace/archivo de video en clips verticales 9:16 con subtítulos
animados, selección IA de momentos, humanización, miniaturas y pack SEO listo para publicar.
Idioma del usuario: español. Responder en español.

## Cómo arrancarlo / operarlo
- Arranque: `start.bat` (instala en primera vez) o `node src/server.js` (puerto 3000, `PORT` en `.env`).
- Salud: `GET /health` → `{"ok":true}`. Si falla, el túnel Cloudflare dará 502 siempre: arreglar el servidor primero.
- Al reiniciar, los jobs `running`/`queued` quedan en `error` (“El servidor se reinició…”): se relanzan desde la UI.
- Windows: NUNCA `Stop-Process -Name node`. Matar solo el PID dueño del puerto 3000 (`Get-NetTCPConnection -LocalPort 3000 -State Listen`).
- PowerShell: sin `&&`, `||`, `head`, `tail`, `grep`, `sed`. Sin ffmpeg/yt-dlp de sistema: van embebidos en `data\bin` (yt-dlp se descarga solo al primer uso, borrarlo para actualizar).
- Logs del servidor al arranque manual quedan en `boot.log` / `boot.err.log` (gitignored).

## Cadena automática anti-429 (el aprendizaje central)
### IA de selección de clips (LLM) — `src/services/analyzer.js`
1. **FreeLLMAPI local (principal)**: desktop Windows, `http://localhost:31415/v1`, modelo `auto`, clave unificada `freellmapi-...`.
   - Puerto FIJO 31415: vive en `%APPDATA%\FreeLLMAPI\config.json` y la app lo reescribe si lo cambias a 3001.
   - Router de 87 proveedores gratis; rota solo: si un proveedor devuelve 429 lo pausa/cooldown y pasa al siguiente (visto en vivo: “1 key is paused by free limits… comes back at 9:06 PM”).
   - Debe estar abierto (bandeja del sistema). Su clave es SOLO para LLM: jamás copiarla a ASR (hay guarda en `settings.js`/`config.js`).
   - Preset en ⚙️ APIs del panel: proveedor “FreeLLMAPI”, base 31415, modelo `auto`.
2. **Groq directo (respaldo `LLM_FALLBACK_*` en `.env`)**: si FreeLLMAPI (todos sus proveedores) falla, Klip reintenta contra Groq sin perder el trabajo.
3. **Heurística local** (`heuristicClips`): si todo falla, selección por reglas y el video IGUAL termina.
- Reintentos cortos por endpoint (2, espera capada ~15 s). Si un proveedor rechaza `response_format`/`max_tokens` (400), se reintenta sin ese parámetro en el mismo endpoint.
- **Tokens de entrada capados**: `LLM_MAX_TRANSCRIPT_CHARS=10000` (antes 16000 → chocaba con TPM). `compactTranscript` fusiona y muestrea uniformemente TODO el video, así el cap no pierde cobertura.
- `LLM_MAX_TOKENS` opcional en `.env` (vacío = máximo del proveedor).

### Transcripción (ASR) — `src/services/transcriber.js` (separada del LLM)
- Groq Whisper cloud por bloques (`ASR_CHUNK_SECONDS=600` en este `.env`; código default 300). Caché por bloque `transcript-NNN.json` CON offset: si cambia el tamaño de bloque, la caché vieja se ignora (no confiar en caché sin offset salvo bloques de 600 s).
- **Reintentos cortos**: 3 intentos, espera capada por `ASR_RETRY_MAX_MS` (def. 65 s). ANTES esperaba hasta 20 min/bloque × 6 y ningún video terminaba: nunca volver a eso.
- **Respaldo local POR BLOQUE** (`localChunkFallback` + `ASR_LOCAL_FALLBACK=true`): si la nube/modelo alterno fallan en un bloque, solo ese bloque se transcribe con Whisper local en CPU (`Xenova/whisper-base`, ONNX, ~150 MB descarga única, lento pero sin límites). El resto sigue en nube/caché.
- Caché global de transcripción por video en `data/transcripts/` (reruns rápidos).
- Groq 429 en videos largos es NORMAL por cuota diaria/TPM: el diseño ya lo absorbe; no diagnosticar como “error”.

## Qué genera cada clip (no romper este contrato)
- Duración uniforme opcional: preset “Fija” (`fixedSeconds`) — TODOS los clips del job con la misma duración objetivo, incluso tras humanizar (alarga ventana y recorta al objetivo). Verificado: objetivo 30 s → 29,8 s reales.
- Humanizar (default ON): jump-cuts de silencios >0,45 s + muletillas, zoom 5 % con drift, color (contraste/saturación/unsharp), bleep de groserías, CTA final. Los subtítulos se remapean tras los cortes.
- Cortes exactos: snap a límites de palabra/frase (`refineBoundaries`), sin medias frases. Trading: gráfico completo (`fit`), sin crop de cursor.
- 3 miniaturas variantes por clip (seek sobre duración real renderizada, no sobre la del análisis).
- SEO por clip listo para publicar: título, descripción, hashtags por tema (`THEME_SEO`), tags en bloques, link al timestamp exacto del original, badges de retención y riesgo de monetización (texto + habla real). Pack completo en `pack-seo.txt` + botón “📋 Copiar pack” en la UI.
- Nº de clips: la UI manda `clips`; el analyzer lo mapea a `count` (1–12). No volver a ese bug.

## Configuración (`.env`, gitignored; plantilla `.env.example`)
- Groq sirve para LLM+ASR con una clave (transcripción sigue Groq aunque el LLM sea FreeLLMAPI).
- Panel ⚙️ APIs guarda en `.env` y aplica en memoria sin reiniciar; endpoints protegidos por `REMOTE_API_TOKEN` si está seteado (OBLIGATORIO si la app va a internet).
- Claves nuevas: `LLM_FALLBACK_BASE_URL/MODEL/API_KEY`, `ASR_RETRY_MAX_MS`, `LLM_MAX_TRANSCRIPT_CHARS`, `LLM_MAX_TOKENS`.

## Acceso remoto / hosting (estado)
- Túnel Cloudflare rápido (`abrir-tunel.bat`): solo con PC encendida y URL cambiante. Si da 502 → servidor local caído primero.
- Sin PC encendida = hosting real: `Dockerfile` + `docker-compose.yml` + `DEPLOY.md` listos (Railway/Render/VPS ~4–7 USD/mes, volumen en `/data`, `REMOTE_API_TOKEN`). Cloudflare Pages/Workers NO sirven (sin Node/FFmpeg/disco). Pendiente elección del usuario.
- En el VPS, FreeLLMAPI debe correr también ahí (localhost:3001 Docker) o usar fallback Groq directo.

## Skills relacionadas
- `seo-video-clips-pack` (custom): packs SEO/scoring para clips cortos.
- Pack `Illyism/seo-skills` (32, global): `youtube-seo`, `seo-title-optimization`, `on-page`, `google-search-console`, `scribiz`, etc.
- En esta sesión (OpenCode) el agente NO usa el FreeLLMAPI local: usa el proveedor que tenga configurado OpenCode. El FreeLLMAPI local es de Klip Studio.

## Historial reciente (commits)
- `1a3ed97` SEO por tema + link por timestamp + pack publicable.
- `1c59a97` duración fija uniforme + Docker/DEPLOY.
- `dc62bde` resiliencia anti-429: FreeLLMAPI (preset+fallback LLM) y transcripción local por bloque.
- `5396b38` preset FreeLLMAPI en puerto 31415 (desktop Windows).
