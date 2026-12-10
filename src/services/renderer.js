"use strict";

const fs = require("fs");
const path = require("path");
const { run } = require("../lib/proc");
const { ffmpegPath, probeMedia } = require("../lib/binaries");
const { buildAss } = require("./captions");
const { buildCropPlan, planToExpression, ratioToNumber } = require("./facetrack");

const OUTPUT_SIZES = {
  "9:16": [1080, 1920],
  "4:5": [1080, 1350],
  "1:1": [1080, 1080],
  "3:4": [1080, 1440],
  "16:9": [1920, 1080],
};

function escapeFilterExpr(expr) {
  return String(expr).replace(/,/g, "\\,").replace(/'/g, "");
}

async function renderClip({
  sourceFile,
  jobDir,
  clip,
  index,
  media,
  words,
  options = {},
  musicFile = null,
  log = () => {},
}) {
  const clipsDir = path.join(jobDir, "clips");
  fs.mkdirSync(clipsDir, { recursive: true });

  const outFile = path.join(clipsDir, `clip-${index}.mp4`);
  const thumbFile = path.join(clipsDir, `clip-${index}.jpg`);
  const assName = `sub-${index}.ass`;
  const assPath = path.join(jobDir, assName);

  const ratio = options.ratio || "9:16";
  const [outW, outH] = OUTPUT_SIZES[ratio] || OUTPUT_SIZES["9:16"];

  const theme = options.theme || "general";
  const isTrading = theme === "trading";

  // En TRADING el encuadre por defecto muestra el GRAFICO COMPLETO: se escala el
  // cuadro entero para que quepa en vertical, sin recortar velas, ejes ni menús.
  // (Si el usuario elige otro encuadre manualmente, se respeta).
  let layout = options.layout || "auto";
  let crop;
  let fb = null;
  let faceInCorner = false;
  let cursorMode = false;

  if (isTrading && (layout === "auto" || layout === "split")) {
    layout = "fit";
    crop = { cropW: media.width, cropH: media.height, plan: [{ t: 0, x: 0, y: 0 }], tracked: false };
    log(`Clip ${index}: tema trading - grafico completo (sin recortar).`);
  } else {
    log(`Clip ${index}: calculando encuadre (tema: ${theme})...`);
    crop = await buildCropPlan({
      sourceFile,
      start: clip.start,
      end: clip.end,
      width: media.width,
      height: media.height,
      ratio,
      mode: "auto",
      maxZoom: 0.45,
      margin: 40,
      log,
    });

    const sourceAR = media.width / media.height;
    const targetAR = outW / outH;
    fb = crop.faceBox || null;
    faceInCorner = Boolean(
      fb && (fb.cx < 0.3 || fb.cx > 0.7 || fb.cy < 0.3 || fb.cy > 0.7)
    );
    cursorMode = crop.mode === "cursor";

    // Layout automatico segun tematica:
    //  - rostro pequeno en esquina -> split (camara + contenido)
    //  - rostro grande/centrado -> face (seguimiento facial)
    //  - cursor detectado -> seguir el cursor (punto de accion)
    //  - sin rostro y formato muy distinto -> blur (fondo desenfocado, cuadro completo)
    //  - sin rostro pero formato parecido -> crop (centrado)
    if (layout === "auto") {
      if (cursorMode) layout = "cursor";
      else if (fb && (crop.faceStability || 0) >= 0.5 && fb.coverage < 0.13 && faceInCorner) layout = "split";
      else if (crop.tracked) layout = "face";
      else if (Math.abs(sourceAR - targetAR) > 0.45) layout = "blur";
      else layout = "crop";
    }
    if (layout === "face" && !crop.tracked) layout = "blur";
    // El split necesita un rostro razonablemente estable; si no, cuadro completo.
    if (layout === "split" && (!fb || (crop.faceStability || 0) < 0.3)) layout = "blur";
    if (layout === "cursor" && !cursorMode) layout = "blur";
  }

  const subs = buildAss({
    words,
    clipStart: clip.start,
    clipEnd: clip.end,
    outPath: assPath,
    hook: clip.hook || "",
    options: { ...options, highlightColor: "#FFE600" },
  });
  const subFilter = subs.events > 0 ? `,subtitles=${assName}` : "";

  log(`Clip ${index}: renderizando (${layout === "split" ? "camara + contenido" : layout === "cursor" ? "seguimiento del cursor" : (layout === "blur" || layout === "fit") ? "cuadro completo" : layout === "face" ? "recorte facial" : "recorte centrado"})...`);

  const args = [
    "-y",
    "-ss", String(clip.start),
    "-to", String(clip.end),
    "-i", sourceFile,
  ];

  if (musicFile && fs.existsSync(musicFile)) {
    args.push("-stream_loop", "-1", "-i", musicFile);
  }

  const filterParts = [];

  if (layout === "split") {
    // Panel superior: camara del rostro zoom + panel inferior: contenido (grafico/ventana)
    const topH = Math.round((outH * 0.45) / 2) * 2;
    const botH = outH - topH;
    const cropAR = outW / topH;

    let cw = Math.max(fb.w * 2.0, fb.h * 2.4 * cropAR);
    let ch = cw / cropAR;
    if (cw > media.width) { cw = media.width; ch = cw / cropAR; }
    if (ch > media.height) { ch = media.height; cw = ch * cropAR; }
    cw = Math.max(16, Math.round(cw / 2) * 2);
    ch = Math.max(16, Math.round(ch / 2) * 2);

    const fx = Math.max(0, Math.min(media.width - cw, Math.round(fb.x + fb.w / 2 - cw / 2)));
    const fy = Math.max(0, Math.min(media.height - ch, Math.round(fb.y + fb.h / 2 - ch / 2)));

    filterParts.push(
      `[0:v]crop=${cw}:${ch}:${fx}:${fy},scale=${outW}:${topH}:flags=lanczos[top]`,
      `[0:v]scale=${outW}:${botH}:force_original_aspect_ratio=increase,crop=${outW}:${botH}[bot]`,
      `[top][bot]vstack=inputs=2,setsar=1${subFilter}[v]`
    );
  } else if (layout === "cursor") {
    // Seguir el cursor del mouse (trading, tutoriales, screencasts)
    const xExpr = escapeFilterExpr(planToExpression(crop.plan, "x", (media.width - crop.cropW) / 2));
    const yExpr = escapeFilterExpr(planToExpression(crop.plan, "y", (media.height - crop.cropH) / 2));
    const vf = `crop=${crop.cropW}:${crop.cropH}:${xExpr}:${yExpr},scale=${outW}:${outH}:flags=lanczos,setsar=1${subFilter}`;
    filterParts.push(`[0:v]${vf}[v]`);
  } else if (layout === "blur" || layout === "fit") {
    // Fondo desenfocado + cuadro COMPLETO centrado (nada se recorta).
    // Ideal para trading, graficos, tutoriales y screencasts.
    const blur = Math.max(8, Math.round(Math.min(outW, outH) / 40));
    filterParts.push(
      `[0:v]split=2[bg][fg]`,
      `[bg]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},boxblur=${blur}:2[bgb]`,
      `[fg]scale=${outW}:${outH}:force_original_aspect_ratio=decrease:flags=lanczos[fgs]`,
      `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1${subFilter}[v]`
    );
  } else {
    const xExpr = escapeFilterExpr(planToExpression(crop.plan, "x", (media.width - crop.cropW) / 2));
    const yExpr = escapeFilterExpr(planToExpression(crop.plan, "y", (media.height - crop.cropH) / 2));
    const vf = `crop=${crop.cropW}:${crop.cropH}:${xExpr}:${yExpr},scale=${outW}:${outH}:flags=lanczos,setsar=1${subFilter}`;
    filterParts.push(`[0:v]${vf}[v]`);
  }
  const hasAudio = media.hasAudio;
  const hasMusic = musicFile && fs.existsSync(musicFile);

  if (hasAudio) {
    filterParts.push(`[0:a]loudnorm=I=-16:TP=-1.5:LRA=11[a0]`);
    if (hasMusic) {
      filterParts.push(`[1:a]volume=0.07[a1]`);
      filterParts.push(`[a0][a1]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`);
    } else {
      filterParts.push(`[a0]anull[aout]`);
    }
  } else if (hasMusic) {
    filterParts.push(`[1:a]volume=0.25[aout]`);
  }

  args.push("-filter_complex", filterParts.join(";"));
  args.push("-map", "[v]");
  if (hasAudio || hasMusic) args.push("-map", "[aout]");

  args.push(
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "20",
    "-pix_fmt", "yuv420p",
    "-profile:v", "high",
    "-movflags", "+faststart"
  );

  if (hasAudio || hasMusic) args.push("-c:a", "aac", "-b:a", "192k", "-ar", "48000");
  else args.push("-an");

  args.push(outFile);

  await run(ffmpegPath, args, { cwd: jobDir, timeoutMs: 30 * 60 * 1000 });

  // Miniatura del clip
  await run(ffmpegPath, [
    "-y", "-ss", "0.3", "-i", outFile,
    "-frames:v", "1", "-q:v", "3", thumbFile,
  ], { cwd: jobDir }).catch(() => {});

  const outMedia = await probeMedia(outFile).catch(() => ({ duration: clip.end - clip.start }));

  log(`Clip ${index}: listo (${Math.round(outMedia.duration)}s).`);

  return {
    file: `/files/${path.basename(jobDir)}/clips/clip-${index}.mp4`,
    thumb: `/files/${path.basename(jobDir)}/clips/clip-${index}.jpg`,
    width: outW,
    height: outH,
    duration: Math.round((outMedia.duration || clip.end - clip.start) * 10) / 10,
    tracked: crop.tracked,
    layout,
    captions: subs.events,
  };
}

/** Genera un archivo de texto con todo el paquete SEO del trabajo. */
function writeSeoPack(jobDir, { meta, analysis, filename = "pack-seo.txt" }) {
  const lines = [
    `PACK SEO - ${meta.title || "Video"}`,
    `Canal: ${meta.uploader || "desconocido"}`,
    `Nicho detectado: ${analysis.niche || "(no detectado)"} | Tono: ${analysis.tone || "-"}`,
    analysis.channelWarning ? `\nADVERTENCIA DE COHERENCIA: ${analysis.channelWarning}\n` : "",
    "",
  ];

  analysis.clips.forEach((clip, i) => {
    const tags = clip.tags;
    const allTags = [...tags.identity, ...tags.protagonists, ...tags.conflict, ...tags.format];
    lines.push(
      `${"=".repeat(60)}`,
      `CLIP ${i + 1}  |  ${clip.start}s - ${clip.end}s  |  Score ${clip.score}/100`,
      `${"=".repeat(60)}`,
      `Gancho: ${clip.hook}`,
      `Por que funciona: ${clip.reason}`,
      "",
      "TITULOS:",
      ...(clip.titles.length ? clip.titles : [clip.title]).map((t, k) => `${k + 1}. ${t}`),
      "",
      "DESCRIPCION:",
      clip.description,
      "",
      "HASHTAGS:",
      clip.hashtags.join(" "),
      "",
      "ETIQUETAS POR BLOQUE:",
      `  Identidad: ${tags.identity.join(", ")}`,
      `  Protagonistas: ${tags.protagonists.join(", ")}`,
      `  Conflicto: ${tags.conflict.join(", ")}`,
      `  Formato: ${tags.format.join(", ")}`,
      "",
      `TODAS LAS ETIQUETAS: ${allTags.join(", ")}`,
      ""
    );
  });

  const out = path.join(jobDir, filename);
  fs.writeFileSync(out, lines.join("\n"), "utf8");
  return out;
}

module.exports = { renderClip, writeSeoPack, OUTPUT_SIZES };
