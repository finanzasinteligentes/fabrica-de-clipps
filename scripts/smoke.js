"use strict";

// Prueba de humo del motor de render sin necesidad de enlace ni API.
// Genera un video sintetico y renderiza un clip vertical con subtitulos.

const fs = require("fs");
const path = require("path");
const { run } = require("../src/lib/proc");
const { ffmpegPath, probeMedia } = require("../src/lib/binaries");
const { renderClip } = require("../src/services/renderer");

(async () => {
  const dir = path.join(__dirname, "tmp");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  const sourceFile = path.join(dir, "source.mp4");
  console.log("Generando video de prueba (1280x720, 30s)...");
  await run(ffmpegPath, [
    "-y",
    "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=30",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=30",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-shortest", sourceFile,
  ]);

  const media = await probeMedia(sourceFile);
  console.log("Media:", media.width, "x", media.height, "|", media.duration, "s");

  const words = [];
  for (let t = 0; t < 12; t += 0.5) {
    words.push({ start: t, end: t + 0.45, word: ["esto", "es", "una", "prueba", "brutal", "de", "klip", "studio", "increible", "secreto", "dinero", "fuego"][Math.floor(t * 2) % 12] });
  }

  const clip = { start: 2, end: 14 };
  const video = await renderClip({
    sourceFile,
    jobDir: dir,
    clip,
    index: 1,
    media,
    words,
    options: { ratio: "9:16", subtitles: true, emojis: true },
    log: (m) => console.log("  " + m),
  });

  const out = path.join(dir, "clips", "clip-1.mp4");
  const exists = fs.existsSync(out);
  const outMedia = exists ? await probeMedia(out) : null;
  console.log("Resultado:", JSON.stringify(video, null, 2));
  console.log("Archivo:", exists, "| tamano:", exists ? Math.round(fs.statSync(out).size / 1024) + " KB" : "-", "|", outMedia && `${outMedia.width}x${outMedia.height} ${outMedia.duration}s`);

  if (!exists || outMedia.width !== 1080 || outMedia.height !== 1920) {
    console.error("FALLO: el clip no se genero con el formato esperado.");
    process.exit(1);
  }
  console.log("OK: render vertical con subtitulos funcionando.");
})();
