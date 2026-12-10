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

/* ---------------- Miniaturas llamativas ---------------- */

function findThumbFont() {
  const candidates = [
    "C:\\Windows\\Fonts\\ariblk.ttf", // Arial Black
    "C:\\Windows\\Fonts\\impact.ttf", // Impact
    "C:\\Windows\\Fonts\\arialbd.ttf", // Arial Bold
  ];
  for (const f of candidates) {
    try { if (fs.existsSync(f)) return f; } catch {}
  }
  return null;
}

function wrapText(text, maxChars, maxLines = 3) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ");
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= maxChars) cur += " " + w;
    else { lines.push(cur); cur = w; }
    if (lines.length >= maxLines) break;
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines.slice(0, maxLines);
}

/** Genera 3 miniaturas por clip (variadas) con el gancho en texto, desde el clip ya renderizado. */
async function generateThumbnails({ outFile, jobDir, clip, index, outW, outH, duration = null }) {
  const thumbDir = path.join(jobDir, "clips");
  const dur = Math.max(1, Number(duration) || clip.end - clip.start);
  const times = [Math.min(1.2, dur * 0.2), dur * 0.5, Math.max(0.8, dur - 1.2)];

  const hook = String(clip.hook || clip.title || "").replace(/\s+/g, " ").trim();
  const font = findThumbFont();
  let fontRel = null;
  let textRel = null;
  if (font) {
    try {
      fontRel = "thumb-font.ttf";
      fs.copyFileSync(font, path.join(jobDir, fontRel));
      const lines = wrapText(hook.toUpperCase().slice(0, 90), 20, 3);
      textRel = `thumb-text-${index}.txt`;
      fs.writeFileSync(path.join(jobDir, textRel), lines.join("\n"), "utf8");
    } catch { fontRel = null; textRel = null; }
  }

  const subsets = (size) => `scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},setsar=1`;
  const styles = [
    {
      name: "gancho-abajo",
      build: () => `${subsets()},drawtext=fontfile=${fontRel}:textfile=${textRel}:fontcolor=#FFE600:fontsize=${Math.round(outW * 0.062)}:line_spacing=6:box=1:boxcolor=black@0.55:boxborderw=22:borderw=4:bordercolor=black:x=(w-text_w)/2:y=h-text_h-${Math.round(outH * 0.12)}`,
    },
    {
      name: "gancho-arriba",
      build: () => `${subsets()},drawtext=fontfile=${fontRel}:textfile=${textRel}:fontcolor=white:fontsize=${Math.round(outW * 0.056)}:line_spacing=6:box=1:boxcolor=#7C5CFF@0.62:boxborderw=22:borderw=3:bordercolor=black:x=(w-text_w)/2:y=${Math.round(outH * 0.08)}`,
    },
    { name: "limpia", build: () => subsets() },
  ];

  const variants = [];
  for (let v = 0; v < styles.length; v++) {
    const st = styles[v];
    const out = path.join(thumbDir, `clip-${index}-thumb-${v + 1}.jpg`);
    let vf;
    try { vf = st.build(); } catch { vf = subsets(); }
    const args = [
      "-y", "-ss", String(times[v % times.length]), "-i", outFile,
      "-frames:v", "1", "-vf", vf, "-q:v", "3", out,
    ];
    try { await run(ffmpegPath, args, { cwd: jobDir, timeoutMs: 60000 }); } catch {}
    if (fs.existsSync(out)) {
      variants.push({ url: `/files/${path.basename(jobDir)}/clips/clip-${index}-thumb-${v + 1}.jpg`, style: st.name });
    }
  }
  return variants;
}


/* ---------------- Humanizar (jump-cuts, zoom, color, bleep, CTA) ---------------- */

// Muletillas que se pueden recortar sin perder sentido (solo si son cortas).
const FILLERS = new Set([
  "eh", "ehh", "eee", "em", "emm", "mmm", "mm", "uh", "uhm", "um", "ah", "ahh",
  "este", "estee", "bueno", "pues", "verdad", "ok", "okay", "osea", "ya",
]);

// Palabras que suelen romper la monetizacion si se oyen tal cual -> se silencian.
const BLEEP_WORDS = new Set([
  "puta", "puto", "putas", "mierda", "joder", "jodido", "cono", "cojones",
  "cabron", "cabrona", "pendejo", "pendeja", "verga", "chinga", "chingar",
  "malparido", "malparida", "hijueputa", "gonorrea", "marica", "culiao", "culiado",
]);

/** Decide que tramos del clip se conservan: quita silencios largos y muletillas. */
function buildKeepPlan(words, clipStart, clipEnd, { maxGap = 0.45, pad = 0.07 } = {}) {
  const dur = Math.max(0.1, clipEnd - clipStart);
  const full = [{ from: 0, to: dur }];
  const list = (Array.isArray(words) ? words : [])
    .filter((w) => w && w.end > clipStart && w.start < clipEnd)
    .map((w) => ({
      start: Math.max(clipStart, w.start) - clipStart,
      end: Math.min(clipEnd, w.end) - clipStart,
      word: String(w.word || ""),
    }));
  if (!list.length) return { intervals: full, removed: 0, keepDuration: dur };

  const intervals = [];
  for (const w of list) {
    const clean = w.word.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    const isFiller = clean && FILLERS.has(clean) && w.end - w.start <= 0.55;
    if (isFiller) continue;
    const from = Math.max(0, w.start - pad);
    const to = Math.min(dur, w.end + pad);
    const last = intervals[intervals.length - 1];
    if (last && from - last.to <= maxGap) last.to = Math.max(last.to, to);
    else intervals.push({ from, to });
  }
  if (!intervals.length) return { intervals: full, removed: 0, keepDuration: dur };

  const keepDuration = intervals.reduce((a, i) => a + (i.to - i.from), 0);
  // Seguridad: si recortaria mas de la mitad, no cortar (evita clips rotos).
  if (keepDuration < dur * 0.55) return { intervals: full, removed: 0, keepDuration: dur };
  return { intervals, removed: dur - keepDuration, keepDuration };
}

/** Reproyecta las palabras al nuevo tiempo (0 = inicio del clip recortado). */
function remapWords(words, intervals, clipStart) {
  const out = [];
  let acc = 0;
  for (const iv of intervals) {
    const a = clipStart + iv.from;
    const b = clipStart + iv.to;
    for (const w of Array.isArray(words) ? words : []) {
      if (w.end <= a || w.start >= b) continue;
      const s = Math.max(w.start, a);
      const e = Math.min(w.end, b);
      out.push({ start: acc + (s - a), end: acc + (e - a), word: w.word });
    }
    acc += iv.to - iv.from;
  }
  return { words: out, duration: Math.round(acc * 1000) / 1000 };
}

function betweenExpr(intervals) {
  return intervals.map((i) => `between(t,${i.from.toFixed(3)},${i.to.toFixed(3)})`).join("+");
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

  // --- Humanizar: quitar silencios/muletillas (jump-cuts) y reproyectar subtitulos ---
  const humanize = options.humanize !== false;
  const fixedSeconds = Math.max(0, Number(options.fixedSeconds) || 0);
  let renderEnd = clip.end;
  let keepPlan;
  if (humanize && Array.isArray(words) && words.length) {
    keepPlan = buildKeepPlan(words, clip.start, renderEnd);
    // Duracion uniforme: si al quitar silencios el clip queda corto, se alarga
    // la ventana hasta recuperar la duracion elegida (y se recorta si se pasa).
    if (fixedSeconds > 0 && keepPlan.removed >= 0.6) {
      const maxEnd = Math.min(media.duration || renderEnd, clip.start + fixedSeconds * 2 + 5);
      let guard = 0;
      while (keepPlan.keepDuration < fixedSeconds - 0.4 && renderEnd < maxEnd && guard++ < 90) {
        renderEnd = Math.min(maxEnd, renderEnd + 1);
        keepPlan = buildKeepPlan(words, clip.start, renderEnd);
      }
      if (keepPlan.keepDuration > fixedSeconds + 0.4) {
        const intervals = keepPlan.intervals.map((x) => ({ ...x }));
        let excess = keepPlan.keepDuration - fixedSeconds;
        for (let i = intervals.length - 1; i >= 0 && excess > 0.01; i--) {
          const len = intervals[i].to - intervals[i].from;
          const cut = Math.min(Math.max(0, len - 0.15), excess);
          intervals[i].to -= cut;
          excess -= cut;
        }
        keepPlan = { intervals, removed: Math.max(0, renderEnd - clip.start - fixedSeconds), keepDuration: fixedSeconds };
      }
    }
  } else {
    keepPlan = { intervals: [{ from: 0, to: clip.end - clip.start }], removed: 0, keepDuration: clip.end - clip.start };
  }
  const fullDur = Math.max(0.1, renderEnd - clip.start);
  const cutApplied = humanize && keepPlan.removed >= 0.6;
  const mapped = cutApplied ? remapWords(words, keepPlan.intervals, clip.start) : null;
  const outDur = cutApplied ? mapped.duration : fullDur;

  const subWords = cutApplied ? mapped.words : words || [];
  const subClipStart = cutApplied ? 0 : clip.start;
  const subClipEnd = cutApplied ? outDur : renderEnd;

  const subs = buildAss({
    words: subWords,
    clipStart: subClipStart,
    clipEnd: subClipEnd,
    outPath: assPath,
    hook: clip.hook || "",
    options: { ...options, highlightColor: "#FFE600" },
  });

  // Palabras a silenciar (bleep) por monetizacion, en tiempo del clip de salida.
  const bleepRanges = [];
  if (humanize) {
    const list = cutApplied
      ? mapped.words
      : (words || [])
          .filter((w) => w && w.end > clip.start && w.start < clip.end)
          .map((w) => ({
            start: Math.max(0, w.start - clip.start),
            end: Math.min(outDur, w.end - clip.start),
            word: w.word,
          }));
    for (const w of list) {
      const clean = String(w.word || "").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
      if (BLEEP_WORDS.has(clean)) {
        bleepRanges.push({ from: Math.max(0, w.start - 0.05), to: Math.min(outDur, w.end + 0.05) });
      }
    }
  }

  const keepExpr = cutApplied ? escapeFilterExpr(betweenExpr(keepPlan.intervals)) : null;
  const bleepExpr = bleepRanges.length
    ? escapeFilterExpr(bleepRanges.map((r) => `between(t,${r.from.toFixed(3)},${r.to.toFixed(3)})`).join("+"))
    : null;

  if (cutApplied) {
    log(`Clip ${index}: humanizado - ${Math.round(keepPlan.removed)}s de silencios/muletillas recortados.`);
  }
  if (bleepRanges.length) {
    log(`Clip ${index}: ${bleepRanges.length} palabra(s) sensible(s) silenciada(s) para monetizacion.`);
  }

  log(`Clip ${index}: renderizando (${layout === "split" ? "camara + contenido" : layout === "cursor" ? "seguimiento del cursor" : (layout === "blur" || layout === "fit") ? "cuadro completo" : layout === "face" ? "recorte facial" : "recorte centrado"})...`);

  const args = [
    "-y",
    "-ss", String(clip.start),
    "-to", String(renderEnd),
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
      `[top][bot]vstack=inputs=2,setsar=1[vb]`
    );
  } else if (layout === "cursor") {
    // Seguir el cursor del mouse (trading, tutoriales, screencasts)
    const xExpr = escapeFilterExpr(planToExpression(crop.plan, "x", (media.width - crop.cropW) / 2));
    const yExpr = escapeFilterExpr(planToExpression(crop.plan, "y", (media.height - crop.cropH) / 2));
    const vf = `crop=${crop.cropW}:${crop.cropH}:${xExpr}:${yExpr},scale=${outW}:${outH}:flags=lanczos,setsar=1`;
    filterParts.push(`[0:v]${vf}[vb]`);
  } else if (layout === "blur" || layout === "fit") {
    // Fondo desenfocado + cuadro COMPLETO centrado (nada se recorta).
    // Ideal para trading, graficos, tutoriales y screencasts.
    const blur = Math.max(8, Math.round(Math.min(outW, outH) / 40));
    filterParts.push(
      `[0:v]split=2[bg][fg]`,
      `[bg]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},boxblur=${blur}:2[bgb]`,
      `[fg]scale=${outW}:${outH}:force_original_aspect_ratio=decrease:flags=lanczos[fgs]`,
      `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1[vb]`
    );
  } else {
    const xExpr = escapeFilterExpr(planToExpression(crop.plan, "x", (media.width - crop.cropW) / 2));
    const yExpr = escapeFilterExpr(planToExpression(crop.plan, "y", (media.height - crop.cropH) / 2));
    const vf = `crop=${crop.cropW}:${crop.cropH}:${xExpr}:${yExpr},scale=${outW}:${outH}:flags=lanczos,setsar=1`;
    filterParts.push(`[0:v]${vf}[vb]`);
  }

  // Post: jump-cuts -> zoom/color "humano" -> subtitulos (ya en tiempo de salida)
  const post = [];
  if (cutApplied) {
    post.push(`select=${keepExpr}`);
    post.push("setpts=N/FRAME_RATE/TB");
  }
  if (humanize) {    const phase = (index * 1.7).toFixed(2);
    const ampX = 8 + (index % 3) * 3;
    const ampY = 6 + (index % 3) * 2;
    post.push(`scale=iw*1.05:ih*1.05:flags=lanczos`);
    post.push(
      `crop=${outW}:${outH}:x='${escapeFilterExpr(`(in_w-out_w)/2+${ampX}*sin(t*0.4+${phase})`)}':y='${escapeFilterExpr(`(in_h-out_h)/2+${ampY}*cos(t*0.3+${phase})`)}'`
    );
    post.push(`eq=contrast=1.05:saturation=1.12:brightness=0.012`);
    post.push(`unsharp=5:5:0.35`);

    // CTA de cierre (2,2 s) para que el clip no termine "en seco".
    const ctaFont = findThumbFont();
    if (ctaFont && outDur > 4) {
      try {
        fs.copyFileSync(ctaFont, path.join(jobDir, "thumb-font.ttf"));
        const ctaFile = `cta-${index}.txt`;
        fs.writeFileSync(path.join(jobDir, ctaFile), "SIGUEME PARA MAS", "utf8");
        const when = `gt(t,${(outDur - 2.2).toFixed(2)})`;
        post.push(
          `drawtext=fontfile=thumb-font.ttf:textfile=${ctaFile}:fontcolor=white:fontsize=${Math.round(outW * 0.044)}:box=1:boxcolor=#7C5CFF@0.62:boxborderw=18:borderw=3:bordercolor=black:x=(w-text_w)/2:y=h-text_h-${Math.round(outH * 0.14)}:enable='${escapeFilterExpr(when)}'`
        );
      } catch {}
    }
  }
  if (subs.events > 0) post.push(`subtitles=${assName}`);
  filterParts.push(`[vb]${post.length ? post.join(",") : "null"}[v]`);

  const hasAudio = media.hasAudio;
  const hasMusic = musicFile && fs.existsSync(musicFile);

  if (hasAudio) {
    filterParts.push(`[0:a]loudnorm=I=-16:TP=-1.5:LRA=11[a0]`);
    const chain = [];
    if (cutApplied) chain.push(`aselect=${keepExpr}`, "asetpts=N/SR/TB");
    if (bleepExpr) chain.push(`volume=enable='${bleepExpr}':volume=0`);
    const aBase = chain.length ? `[a0]${chain.join(",")}[a0b]` : null;
    if (aBase) filterParts.push(aBase);
    const aOut = aBase ? "[a0b]" : "[a0]";
    if (hasMusic) {
      filterParts.push(`[1:a]volume=0.07[a1]`);
      filterParts.push(`${aOut}[a1]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`);
    } else {
      filterParts.push(`${aOut}anull[aout]`);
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

  // Miniaturas variadas (3 por clip) con el gancho en texto
  let thumbs = [];
  try {
    thumbs = await generateThumbnails({ outFile, jobDir, clip, index, outW, outH, duration: outDur });
  } catch {}
  // Poster del video = primera miniatura (o recorte limpio de respaldo)
  const cleanThumb = path.join(clipsDir, `clip-${index}-thumb-3.jpg`);
  if (fs.existsSync(cleanThumb)) {
    try { fs.copyFileSync(cleanThumb, thumbFile); } catch {}
  } else {
    await run(ffmpegPath, [
      "-y", "-ss", "0.3", "-i", outFile,
      "-frames:v", "1", "-q:v", "3", thumbFile,
    ], { cwd: jobDir }).catch(() => {});
  }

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
    humanized: humanize,
    cutSeconds: Math.round(keepPlan.removed * 10) / 10,
    captions: subs.events,
    thumbs,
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
      `Retencion estimada: ${clip.retention != null ? clip.retention + "/100" : "-"}  |  Apto para anuncios: ${
        clip.monetization ? (clip.monetization.safe ? "SI" : "REVISAR") : "-"
      }`,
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
      "",
      `LINK AL MINUTO: ${clip.link || "(sin link)"}`,
      "",
      "--- LISTO PARA PUBLICAR (copiar y pegar) ---",
      `TITULO: ${clip.titles[0] || clip.title || clip.hook}`,
      "DESCRIPCION:",
      clip.description,
      `HASHTAGS: ${clip.hashtags.join(" ")}`,
      `ETIQUETAS: ${allTags.join(", ")}`,
      `LINK: ${clip.link || ""}`,
      "",
      "RETENCION Y MONETIZACION:",
      `  Retencion estimada: ${clip.retention != null ? clip.retention + "/100" : "-"}`,
      `  Apto para anuncios: ${clip.monetization ? (clip.monetization.safe ? "SI" : "REVISAR") : "-"}`,
      ...((clip.monetization?.tips) || []).map((t) => `  - ${t}`),
      ""
    );
  });

  const out = path.join(jobDir, filename);
  fs.writeFileSync(out, lines.join("\n"), "utf8");
  return out;
}

module.exports = { renderClip, writeSeoPack, OUTPUT_SIZES };
