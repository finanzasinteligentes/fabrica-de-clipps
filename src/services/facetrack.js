"use strict";

const path = require("path");
const { spawn } = require("child_process");
const { ffmpegPath } = require("../lib/binaries");

const MODEL_DIR = path.dirname(require.resolve("@vladmandic/face-api/package.json")) + "/model";

let faceApi = null;
let modelReady = null;

function ratioToNumber(ratio) {
  if (typeof ratio === "number") return ratio;
  const map = { "9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1, "16:9": 16 / 9, "3:4": 3 / 4 };
  return map[String(ratio)] || 9 / 16;
}

/** Calcula el rectangulo de recorte objetivo dentro del video original. */
function computeCrop(width, height, ratio) {
  const target = ratioToNumber(ratio);
  const sourceAR = width / height;
  if (Math.abs(sourceAR - target) < 0.01) {
    return { cropW: width, cropH: height, dynamicX: false, dynamicY: false };
  }
  if (sourceAR > target) {
    const cropW = Math.round(height * target / 2) * 2;
    return { cropW: Math.min(cropW, width), cropH: height, dynamicX: true, dynamicY: false };
  }
  const cropH = Math.round((width / target) / 2) * 2;
  return { cropW: width, cropH: Math.min(cropH, height), dynamicX: false, dynamicY: true };
}

async function loadModels() {
  if (modelReady) return modelReady;
  modelReady = (async () => {
    const fa = require("@vladmandic/face-api");
    await fa.nets.tinyFaceDetector.loadFromDisk(MODEL_DIR);
    faceApi = fa;
    return fa;
  })().catch((err) => {
    console.warn("[facetrack] No se pudo cargar el detector de rostros:", err.message);
    modelReady = null;
    return null;
  });
  return modelReady;
}

/** Extrae fotogramas RGB crudos del segmento de video. */
function extractFrames(sourceFile, start, end, fps, width) {
  return new Promise((resolve, reject) => {
    const args = [
      "-v", "error",
      "-ss", String(start),
      "-to", String(end),
      "-i", sourceFile,
      "-vf", `fps=${fps},scale=${width}:-2`,
      "-f", "rawvideo",
      "-pix_fmt", "rgb24",
      "-",
    ];
    const child = spawn(ffmpegPath, args, { windowsHide: true });
    const buffers = [];
    let err = "";
    child.stdout.on("data", (b) => buffers.push(b));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`Extraccion de fotogramas fallo: ${err.slice(-300)}`));
      resolve(Buffer.concat(buffers));
    });
  });
}

/** Resume las cajas de rostro detectadas (mediana) y su cobertura en el fotograma. */
function summarizeBoxes(boxes, width, height) {
  if (!boxes.length) return null;
  const median = (arr) => arr.slice().sort((a, b) => a - b)[Math.floor(arr.length / 2)];
  const box = {
    x: Math.round(median(boxes.map((b) => b.x))),
    y: Math.round(median(boxes.map((b) => b.y))),
    w: Math.round(median(boxes.map((b) => b.w))),
    h: Math.round(median(boxes.map((b) => b.h))),
  };
  box.cx = (box.x + box.w / 2) / width;
  box.cy = (box.y + box.h / 2) / height;
  box.coverage = (box.w * box.h) / (width * height);
  return box;
}

/**
 * Detecta el cursor del mouse en un segmento de video.
 * El cursor de Windows es un punto blanco brillante con borde negro que se
 * desplaza rapidamente por la pantalla. Lo buscamos como el punto de mayor
 * contraste que cambia de posicion bruscamente entre frames consecutivos.
 * Devuelve { points: [{t, x, y}], stability: 0..1 } o null.
 */
async function detectMouseCursor(sourceFile, start, end, width, height, log = () => {}) {
  const W = 480;
  const H = Math.max(2, 2 * Math.round((W * height) / (width * 2)));
  const duration = Math.max(1, end - start);
  const fps = duration <= 30 ? 1 : 0.5;

  let raw;
  try {
    raw = await extractFrames(sourceFile, start, end, fps, W);
  } catch (err) {
    log(`No se pudieron analizar fotogramas para el cursor (${err.message}).`);
    return null;
  }

  const frameSize = W * H * 3;
  const frames = Math.floor(raw.length / frameSize);
  if (frames < 2) return null;

  const tf = require("@tensorflow/tfjs");
  const points = [];
  let prevGray = null;

  for (let i = 0; i < frames; i++) {
    const slice = raw.subarray(i * frameSize, (i + 1) * frameSize);
    const floats = new Float32Array(frameSize);
    for (let k = 0; k < frameSize; k++) floats[k] = slice[k];
    const tensor = tf.tensor3d(floats, [H, W, 3]);

    // Convertir a escala de grises simple (promedio de canales)
    const gray = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = (y * W + x) * 3;
        gray[y * W + x] = (floats[idx] + floats[idx + 1] + floats[idx + 2]) / 3;
      }
    }
    tensor.dispose();

    if (prevGray) {
      // Buscar el punto de mayor cambio brusco (cursor moviéndose)
      let maxDiff = 0;
      let mx = W / 2, my = H / 2;
      for (let y = 2; y < H - 2; y++) {
        for (let x = 2; x < W - 2; x++) {
          const d = Math.abs(gray[y * W + x] - prevGray[y * W + x]);
          if (d > maxDiff && d > 40) { // umbral de movimiento brusco
            maxDiff = d;
            mx = x;
            my = y;
          }
        }
      }

      // Validar que sea un punto pequeño y brillante (cursor blanco)
      const bright = gray[my * W + mx] > 200;
      if (bright && maxDiff > 60) {
        const sx = width / W;
        const sy = height / H;
        points.push({ t: i / fps, x: Math.round(mx * sx), y: Math.round(my * sy) });
      }
    }
    prevGray = gray;
  }

  if (points.length < frames * 0.2) return null;

  const stability = points.length / frames;
  log(`Cursor del mouse detectado en ${points.length}/${frames} fotogramas.`);
  return { points, stability };
}

/**
 * Aplica suavizado exponencial fuerte para evitar paneos bruscos.
 */
function smoothPoint(last, curr, alpha) {
  if (!last) return curr;
  return {
    t: curr.t,
    x: Math.round(last.x + (curr.x - last.x) * alpha),
    y: Math.round(last.y + (curr.y - last.y) * alpha),
  };
}

/**
 * Clampa el recorte para que no se salga del video y mantenga margenes.
 */
function clamp(x, y, w, h, videoW, videoH, margin = 0) {
  const cx = Math.max(margin, Math.min(videoW - w - margin, x));
  const cy = Math.max(margin, Math.min(videoH - h - margin, y));
  return { x: cx, y: cy };
}

/**
 * Analiza el video y devuelve un plan de recorte.
 * mode: "face" | "cursor" | "auto" | "center"
 * maxZoom: factor maximo de acercamiento (1 = sin recorte, 0.4 = zoom x2.5)
 */
async function buildCropPlan({ sourceFile, start, end, width, height, ratio, mode = "auto", maxZoom = 0.45, margin = 40, log = () => {} }) {
  const { cropW, cropH, dynamicX, dynamicY } = computeCrop(width, height, ratio);
  const centerX = Math.round((width - cropW) / 2);
  const centerY = Math.round((height - cropH) / 2);

  // Limitar el zoom: no recortar mas de lo permitido por maxZoom
  const maxCropW = Math.round(width * maxZoom);
  const maxCropH = Math.round(height * maxZoom);
  const safeCropW = Math.min(cropW, maxCropW);
  const safeCropH = Math.min(cropH, maxCropH);

  if (!dynamicX && !dynamicY) {
    return { cropW: width, cropH: height, plan: [{ t: 0, x: 0, y: 0 }], tracked: false };
  }

  const duration = Math.max(1, end - start);
  const fps = duration <= 20 ? 1 : 0.5;
  let fa = await loadModels();
  if (!fa) {
    log("Seguimiento no disponible. Usando recorte centrado.");
    return { cropW: safeCropW, cropH: safeCropH, plan: [{ t: 0, x: centerX, y: centerY }], tracked: false };
  }

  const sampleWidth = width >= 1280 ? 480 : 320;
  const sampleHeight = Math.max(2, 2 * Math.round((sampleWidth * height) / (width * 2)));

  // Modo cursor: detectar el mouse primero
  let cursorPoints = null;
  if (mode === "cursor" || (mode === "auto" && !await faceDetectorAvailable(fa, sourceFile, start, end, sampleWidth, sampleHeight))) {
    log("Detectando cursor del mouse para el encuadre...");
    cursorPoints = await detectMouseCursor(sourceFile, start, end, width, height, log);
  }

  log("Detectando rostros para el encuadre vertical...");
  let raw;
  try {
    raw = await extractFrames(sourceFile, start, end, fps, sampleWidth);
  } catch (err) {
    log(`No se pudieron analizar fotogramas (${err.message}). Recorte centrado.`);
    return { cropW: safeCropW, cropH: safeCropH, plan: [{ t: 0, x: centerX, y: centerY }], tracked: false };
  }

  const frameSize = sampleWidth * sampleHeight * 3;
  const frames = Math.floor(raw.length / frameSize);
  const options = new fa.TinyFaceDetectorOptions({
    inputSize: sampleWidth >= 480 ? 320 : 224,
    scoreThreshold: 0.25,
  });

  const plan = [];
  const boxes = [];
  let lastX = centerX;
  let lastY = centerY;
  let found = 0;
  let cursorIndex = 0;

  for (let i = 0; i < frames; i++) {
    const slice = raw.subarray(i * frameSize, (i + 1) * frameSize);
    const floats = new Float32Array(frameSize);
    for (let k = 0; k < frameSize; k++) floats[k] = slice[k];

    const tf = require("@tensorflow/tfjs");
    const tensor = tf.tensor3d(floats, [sampleHeight, sampleWidth, 3]);
    let detection = null;
    try {
      detection = await fa.detectSingleFace(tensor, options);
    } catch {}
    tensor.dispose();

    let x = lastX;
    let y = lastY;
    let usedCursor = false;

    // Prioridad: cursor si esta activo y hay puntos, sino rostro
    if (cursorPoints && cursorPoints.length > cursorIndex) {
      const cp = cursorPoints[cursorIndex];
      if (Math.abs(cp.t - i / fps) < 1 / fps + 0.1) {
        // Alinear cursor al centro del recorte, con margen
        x = Math.round(cp.x - safeCropW / 2);
        y = Math.round(cp.y - safeCropH / 2);
        usedCursor = true;
        cursorIndex++;
      }
    }

    if (!usedCursor && detection) {
      found++;
      const box = detection.box;
      boxes.push({
        x: box.x * (width / sampleWidth),
        y: box.y * (height / sampleHeight),
        w: box.width * (width / sampleWidth),
        h: box.height * (height / sampleHeight),
      });
      const cx = (box.x + box.width / 2) * (width / sampleWidth);
      const cy = (box.y + box.height / 2) * (height / sampleHeight);
      if (dynamicX) x = Math.round(cx - safeCropW / 2);
      if (dynamicY) y = Math.round(cy - safeCropH / 2);
    }

    // Suavizado fuerte para evitar paneos bruscos (alpha menor = mas estable)
    const alpha = usedCursor ? 0.3 : 0.35;
    if (i === 0) {
      lastX = x;
      lastY = y;
    } else {
      lastX = Math.round(lastX + (x - lastX) * alpha);
      lastY = Math.round(lastY + (y - lastY) * alpha);
    }

    const { x: cx, y: cy } = clamp(lastX, lastY, safeCropW, safeCropH, width, height, margin);
    plan.push({ t: i / fps, x: cx, y: cy });
  }

  const trackedByFace = found > 0;
  const trackedByCursor = Boolean(cursorPoints && cursorPoints.length > 0);

  if (!plan.length || (!trackedByFace && !trackedByCursor)) {
    const wb = await probeWebcam(sourceFile, start, end, width, height, fa);
    if (wb) {
      const faceBox = { ...wb, cx: (wb.x + wb.w / 2) / width, cy: (wb.y + wb.h / 2) / height, coverage: (wb.w * wb.h) / (width * height) };
      log(`Webcam detectada (${Math.round(faceBox.coverage * 1000) / 10}% del cuadro). Layout camara + contenido.`);
      return {
        cropW: safeCropW, cropH: safeCropH,
        plan: [{ t: 0, x: centerX, y: centerY }],
        tracked: false,
        faceBox, faceStability: 0.9,
        mode: "webcam",
      };
    }
    log("No se detectaron rostros ni cursor. Recorte centrado.");
    return { cropW: safeCropW, cropH: safeCropH, plan: [{ t: 0, x: centerX, y: centerY }], tracked: false, mode: "center" };
  }

  // Interpola los puntos para paneo fluido
  const smooth = [];
  for (let i = 0; i < plan.length; i++) {
    smooth.push(plan[i]);
    if (i + 1 < plan.length) {
      const a = plan[i], b = plan[i + 1];
      const steps = 3;
      for (let k = 1; k < steps; k++) {
        const f = k / steps;
        smooth.push({ t: a.t + (b.t - a.t) * f, x: Math.round(a.x + (b.x - a.x) * f), y: Math.round(a.y + (b.y - a.y) * f) });
      }
    }
  }

  log(`Encuadre listo (${found}/${frames} rostros, cursor: ${trackedByCursor ? "si" : "no"}).`);
  return {
    cropW: safeCropW, cropH: safeCropH, plan: smooth, tracked: true,
    faceBox: trackedByFace ? summarizeBoxes(boxes, width, height) : null,
    faceStability: trackedByFace ? found / frames : 0,
    cursorStability: trackedByCursor ? cursorPoints.length / frames : 0,
    mode: trackedByCursor ? "cursor" : "face",
  };
}

/** Detecta una webcam pequena en una esquina (trading, screencasts, videollamadas).
 *  Devuelve la caja del rostro en coordenadas del video completo, o null. */
async function probeWebcam(sourceFile, start, end, width, height, fa) {
  try {
    const duration = Math.max(1, end - start);
    const sampleWidth = width >= 1280 ? 480 : 320;
    const sampleHeight = Math.max(2, 2 * Math.round((sampleWidth * height) / (width * 2)));
    const raw = await extractFrames(sourceFile, start, start + Math.min(3, duration), 1, sampleWidth);
    const frameSize = sampleWidth * sampleHeight * 3;
    const frameCount = Math.floor(raw.length / frameSize);
    if (!frameCount) return null;
    const options = new fa.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.3 });
    const tf = require("@tensorflow/tfjs");
    const boxesFound = [];
    for (let i = 0; i < frameCount; i++) {
      const slice = raw.subarray(i * frameSize, (i + 1) * frameSize);
      const floats = new Float32Array(frameSize);
      for (let k = 0; k < frameSize; k++) floats[k] = slice[k];
      const tensor = tf.tensor3d(floats, [sampleHeight, sampleWidth, 3]);
      let det = null;
      try { det = await fa.detectSingleFace(tensor, options); } catch {}
      tensor.dispose();
      if (det && det.box) boxesFound.push(det.box);
    }
    if (!boxesFound.length) return null;
    const n = boxesFound.length;
    const avg = boxesFound.reduce((a, b) => ({ x: a.x + b.x, y: a.y + b.y, w: a.w + b.w, h: a.h + b.h }), { x: 0, y: 0, w: 0, h: 0 });
    const scaleX = width / sampleWidth;
    const scaleY = height / sampleHeight;
    const box = {
      x: Math.round((avg.x / n) * scaleX),
      y: Math.round((avg.y / n) * scaleY),
      w: Math.round((avg.w / n) * scaleX),
      h: Math.round((avg.h / n) * scaleY),
    };
    // Solo cuenta como webcam si el rostro es pequeno (inset), no un primer plano.
    const coverage = (box.w * box.h) / (width * height);
    if (coverage > 0.35) return null;
    return box;
  } catch {
    return null;
  }
}

/** Comprueba rapidamente si hay rostro en el segmento para decidir modo auto. */
async function faceDetectorAvailable(fa, sourceFile, start, end, sampleWidth, sampleHeight) {
  try {
    const duration = Math.max(1, end - start);
    const raw = await extractFrames(sourceFile, start, start + Math.min(2, duration), 1, sampleWidth);
    const frameSize = sampleWidth * sampleHeight * 3;
    if (raw.length < frameSize) return false;
    const tf = require("@tensorflow/tfjs");
    const floats = new Float32Array(frameSize);
    for (let k = 0; k < frameSize; k++) floats[k] = raw[k];
    const tensor = tf.tensor3d(floats, [sampleHeight, sampleWidth, 3]);
    const det = await fa.detectSingleFace(tensor, new fa.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.3 }));
    tensor.dispose();
    return Boolean(det);
  } catch {
    return false;
  }
}

/** Convierte el plan en una expresion FFmpeg segun el eje (x o y). */
function planToExpression(plan, key, fallback) {
  if (plan.length <= 1) return String(plan[0]?.[key] ?? fallback);
  let expr = String(plan[plan.length - 1][key]);
  for (let i = plan.length - 2; i >= 0; i--) {
    expr = `if(lt(t,${plan[i + 1].t.toFixed(2)}),${plan[i][key]},${expr})`;
  }
  return expr;
}

module.exports = { buildCropPlan, computeCrop, planToExpression, ratioToNumber, detectMouseCursor };
