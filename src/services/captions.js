"use strict";

const fs = require("fs");

const EMOJIS = [
  [/\b(dinero|pagara|pago|ingresos|rico|millon|ganancia|dolar|precio|trading)\b/i, "💰"],
  [/\b(fuego|brutal|epico|increible|locura)\b/i, "🔥"],
  [/\b(muere|muerte|mato|sangre|peligro|terror|miedo|susto)\b/i, "😱"],
  [/\b(traicion|traiciono|infidelidad|engaño|mentira)\b/i, "💔"],
  [/\b(secreto|nadie|oculto|verdad)\b/i, "🤫"],
  [/\b(gana|gano|victoria|exito|mejor)\b/i, "🏆"],
  [/\b(error|fallo|peor|problema|desastre)\b/i, "⚠️"],
  [/\b(risa|gracioso|humor|jaja)\b/i, "😂"],
  [/\b(amor|beso|pareja|novia|novio)\b/i, "❤️"],
  [/\b(tiempo|hoy|ahora|rapido)\b/i, "⏱️"],
  [/\b(comida|fruta|comer|cocina)\b/i, "🍎"],
  [/\b(juego|gaming|partida|nivel)\b/i, "🎮"],
  [/\b(vela|grafico|grafica|tendencia|soporte|resistencia)\b/i, "📈"],
];

const PRESETS = {
  classic: { font: "Arial Black", border: 1, outline: 9, shadow: 3, highlight: "#FFE600", back: "&H99000000" },
  box: { font: "Arial Black", border: 3, outline: 18, shadow: 0, highlight: "#FFE600", back: "&HCC000000" },
  neon: { font: "Arial Black", border: 1, outline: 11, shadow: 4, highlight: "#00E5FF", back: "&H99000000" },
};

function emojiFor(text) {
  for (const [re, emoji] of EMOJIS) if (re.test(text)) return emoji;
  return "";
}

function assColor(hex) {
  const h = hex.replace("#", "");
  return `&H00${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
}

function escapeAss(text) {
  return String(text)
    .replace(/\\/g, "\\\\")
    .replace(/[{}]/g, "")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function timeToAss(seconds) {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const cs = Math.round((s - Math.floor(s)) * 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function chunkWords(words, maxWords = 3, maxGap = 0.5) {
  const chunks = [];
  let current = [];
  for (const w of words) {
    if (!current.length) { current.push(w); continue; }
    const prev = current[current.length - 1];
    const gap = w.start - prev.end;
    if (current.length >= maxWords || gap > maxGap) {
      chunks.push(current);
      current = [w];
    } else {
      current.push(w);
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/** Envuelve un texto largo en varias lineas ASS. */
function wrapText(text, perLine = 30, maxLines = 3) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    if ((line + " " + word).trim().length > perLine) {
      if (line) lines.push(line.trim());
      line = word;
    } else {
      line = (line + " " + word).trim();
    }
    if (lines.length >= maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line.trim());
  return lines.join("\\N");
}

/**
 * Genera un ASS con subtitulos animados palabra por palabra y hook opcional.
 */
function buildAss({ words, clipStart, clipEnd, outPath, hook = "", options = {} }) {
  const preset = PRESETS[options.captionStyle] || PRESETS.classic;
  const highlight = assColor(preset.highlight);
  const white = assColor("#FFFFFF");
  const useEmojis = options.emojis !== false;
  const enableCaptions = options.subtitles !== false;
  const showHook = options.hooks !== false && Boolean(hook);
  const hookSeconds = Number(options.hookSeconds) || 4;
  const duration = Math.max(0, clipEnd - clipStart);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Main,${preset.font},92,${white},${white},&H00000000,${preset.back},-1,0,0,0,100,100,1,0,${preset.border},${preset.outline},${preset.shadow},2,60,60,500,1
Style: Hook,${preset.font},58,${white},${white},&H00000000,&H99000000,-1,0,0,0,100,100,0,0,3,12,0,8,80,80,150,1
Style: Emoji,Segoe UI Emoji,140,${white},${white},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines = [];
  const emojiLines = [];
  let events = 0;

  // Hook overlay (linea de apertura arriba)
  if (showHook && duration > 0.5) {
    const text = wrapText(hook, 30, 3);
    const end = Math.min(hookSeconds, duration);
    lines.push({
      start: 0,
      line: `Dialogue: 0,${timeToAss(0)},${timeToAss(end)},Hook,,0,0,0,,{\\fad(180,220)}${text}`,
    });
    events++;
  }

  if (enableCaptions) {
    const inside = words
      .filter((w) => w.end > clipStart + 0.05 && w.start < clipEnd - 0.05)
      .map((w) => ({
        start: Math.max(w.start, clipStart) - clipStart,
        end: Math.min(w.end, clipEnd) - clipStart,
        word: w.word,
      }));

    const chunks = chunkWords(inside);

    for (const chunk of chunks) {
      const wordsText = chunk.map((w) => escapeAss(w.word));
      const chunkText = wordsText.join(" ");
      const emoji = useEmojis ? emojiFor(chunkText) : "";
      const size = chunk.length >= 3 ? 74 : chunk.length === 2 ? 84 : 96;

      for (let i = 0; i < chunk.length; i++) {
        const start = chunk[i].start;
        const nextStart = chunk[i + 1]?.start ?? chunk[i].end + 0.16;
        const end = Math.max(nextStart, start + 0.12);
        if (end - start < 0.03) continue;

        const parts = wordsText.map((txt, idx) =>
          idx === i ? `{\\c${highlight}}${txt}{\\c${white}}` : txt
        );
        const text = parts.join(" ");
        const anim = `{\\fscx106\\fscy106\\t(0,70,\\fscx100\\fscy100)}`;
        const line = `Dialogue: 0,${timeToAss(start)},${timeToAss(end)},Main,,0,0,0,,{\\fs${size}}${anim}${text}`;

        const prev = lines[lines.length - 1];
        if (prev && prev.start >= start - 0.02) continue;

        if (emoji && i === 0) {
          emojiLines.push(
            `Dialogue: 0,${timeToAss(chunk[0].start)},${timeToAss(chunk[chunk.length - 1].end + 0.2)},Emoji,,0,0,0,,{\\pos(540,1110)\\fscx112\\fscy112\\t(0,90,\\fscx100\\fscy100)}${emoji}`
          );
        }

        lines.push({ start, line });
        events++;
      }
    }
  }

  fs.writeFileSync(outPath, header + [...lines.map((l) => l.line), ...emojiLines].join("\n") + "\n", "utf8");
  return { path: outPath, events };
}

module.exports = { buildAss, timeToAss, assColor };
