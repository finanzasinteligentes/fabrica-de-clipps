# Acceso desde el celular con el PC apagado

Para usar la app fuera de tu Wi-Fi **sin tener el PC encendido**, la app tiene que
correr en un servidor en la nube (un "VPS" o un hosting con Docker). El túnel de
Cloudflare que usas ahora **no sirve** para eso: depende de que tu PC esté prendido.

El proyecto ya trae `Dockerfile` y `docker-compose.yml` listos.

> ⚠️ Importante: la app descarga videos, transcribe y renderiza con FFmpeg.
> Necesita **disco** (los jobs pesan cientos de MB) y algo de CPU. Por eso los
> hostings "gratis sin disco" (Vercel, Netlify, Cloudflare Pages) **no sirven**.
> El plan más barato realista es ~5 USD/mes.

---

## Opción A — Railway (la más fácil, ~5 USD/mes)

1. Crea cuenta en <https://railway.app> y **New Project → Deploy from GitHub repo**
   (`finanzasinteligentes/fabrica-de-clipps`). Railway detecta el `Dockerfile`.
2. En **Variables** agrega las mismas del `.env`:
   `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, `ASR_API_KEY`, `ASR_BASE_URL`,
   `ASR_MODEL`, `ASR_PROVIDER`, `DEFAULT_CLIPS` y **`REMOTE_API_TOKEN`**
   (una clave larga inventada; sin ella cualquiera puede cambiar tus APIs).
3. En **Settings → Volumes** agrega un volumen montado en **`/data`**
   (sin volumen se pierden los clips y la caché al reiniciar).
4. **Settings → Networking → Generate Domain**: te da una URL tipo
   `https://fabrica-de-clips.up.railway.app`. Esa la abres en el celular.
5. Entra a la URL, abre `⚙️ APIs`, y si te pide token, usa el `REMOTE_API_TOKEN`.

## Opción B — Render (parecido)

1. <https://render.com> → **New → Web Service** → conecta el repo.
2. Runtime **Docker**, plan **Starter** (el free duerme y no tiene disco).
3. Disco persistente montado en `/data` (mínimo 1 GB).
4. Variables iguales que en la Opción A.

## Opción C — VPS propio (más barato a largo plazo)

Cualquier VPS con 2 GB de RAM (Hetzner CX22 ~4 €/mes, Oracle Cloud gratis ARM):

```bash
# en el servidor (Ubuntu)
sudo apt update && sudo apt install -y docker.io docker-compose-v2 git
git clone https://github.com/finanzasinteligentes/fabrica-de-clipps.git klip
cd klip
cp .env.example .env 2>/dev/null || true   # edita .env con tus claves
docker compose up -d --build
```

Luego, para tener **HTTPS y URL fija** sin abrir puertos, usa un túnel con nombre
de Cloudflare (una sola vez):

```bash
cloudflared tunnel login
cloudflared tunnel create klip
cloudflared tunnel route dns klip clips.tudominio.com
cloudflared tunnel run --url http://localhost:3000 klip
```

o simplemente abre el puerto 3000 con un proxy (Caddy/Nginx) y tu dominio.

---

## Notas reales que conviene saber

- **YouTube y las IP de datacenter**: a veces YouTube bloquea descargas desde
  servidores. Si pasa, exporta las cookies de tu navegador a
  `data/cookies.txt` y agrega `--cookies` en la descarga, o usa enlaces directos
  (MP4) mientras tanto.
- **yt-dlp se actualiza solo** en `data/bin` al primer uso; si YouTube cambia,
  borra ese archivo y se vuelve a descargar.
- **Seguridad**: con la app en internet, activa `REMOTE_API_TOKEN`. Sin él
  cualquiera puede abrir `⚙️ APIs` y gastar tus claves.
- **Límites de transcripción**: Groq tiene tope por minuto/hora. Para videos
  largos en la nube conviene `ASR_PROVIDER=local` (más lento, sin límite) o un
  plan pago.
- **Disco**: cada video de 1 h puede ocupar 1–2 GB entre fuente y clips. Limpia
  `data/jobs` de vez en cuando (o pon un cron).

## Sobre el repo que encontraste (DIGIRGCLIPPINGFREE)

Es una app parecida, pero **también es 100 % local**: su README dice que escucha
en `127.0.0.1` y su acceso móvil es solo por Wi-Fi (igual que nuestro túnel).
No resuelve el "PC apagado"; además está en Python/FastAPI, así que migrar a esa
base sería empezar de nuevo. Sí tiene ideas buenas que podemos copiar sin migrar:
más layouts de facecam, 5 estilos de subtítulos y detección por picos de audio.
