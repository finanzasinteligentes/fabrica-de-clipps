"use strict";

const config = require("../config");

/** Detecta la tematica del video a partir de titulo, descripcion y contexto del usuario. */
/** SEO por temática: hashtags y etiquetas de respaldo para que cada clip
 *  siempre salga con material listo aunque la IA no devuelva todo. */
const THEME_SEO = {
  trading: {
    hashtags: ["#trading", "#forex", "#analisisTecnico", "#bolsa", "#inversiones"],
    tags: {
      identity: ["trading", "analisis tecnico", "bolsa", "inversiones"],
      conflict: ["entrada", "soporte y resistencia", "gestion de riesgo"],
      format: ["shorts", "educativo", "clip"],
    },
  },
  deportes: {
    hashtags: ["#futbol", "#gol", "#deportes", "#futbolenespanol", "#shorts"],
    tags: {
      identity: ["futbol", "deportes", "partido"],
      conflict: ["gol", "jugada", "atajada"],
      format: ["shorts", "highlight", "clip"],
    },
  },
  frutinovelas: {
    hashtags: ["#novelas", "#drama", "#chisme", "#historias", "#shorts"],
    tags: {
      identity: ["novela", "drama", "historia"],
      conflict: ["traicion", "revelacion", "conflicto"],
      format: ["shorts", "viral", "clip"],
    },
  },
  videogames: {
    hashtags: ["#gaming", "#gameplay", "#videojuegos", "#shorts", "#gamer"],
    tags: {
      identity: ["gaming", "videojuegos", "gameplay"],
      conflict: ["jugada epica", "boss", "victoria"],
      format: ["shorts", "gaming", "clip"],
    },
  },
  podcast: {
    hashtags: ["#podcast", "#entrevista", "#consejos", "#reflexion", "#shorts"],
    tags: {
      identity: ["podcast", "entrevista", "conversacion"],
      conflict: ["consejo", "reflexion", "revelacion"],
      format: ["shorts", "podcast", "clip"],
    },
  },
  horror: {
    hashtags: ["#terror", "#paranormal", "#historiasdeterror", "#miedo", "#shorts"],
    tags: {
      identity: ["terror", "paranormal", "misterio"],
      conflict: ["susto", "aparicion", "miedo"],
      format: ["shorts", "terror", "clip"],
    },
  },
  general: {
    hashtags: ["#shorts", "#viral", "#parati", "#clips", "#trending"],
    tags: {
      identity: ["clips", "shorts", "momentos"],
      conflict: ["momentos virales", "reaccion", "historia"],
      format: ["shorts", "viral", "clip"],
    },
  },
};

function themeSeo(theme) {
  return THEME_SEO[theme] || THEME_SEO.general;
}

/** Link al minuto exacto del clip en el video original. */
function timestampLink(url, seconds) {
  if (!url) return "";
  const t = Math.max(0, Math.floor(Number(seconds) || 0));
  try {
    const u = new URL(url);
    u.searchParams.set("t", `${t}s`);
    return u.toString();
  } catch {
    return `${url}${url.includes("?") ? "&" : "?"}t=${t}s`;
  }
}

/** Completa titulo/descripcion/hashtags/etiquetas con el SEO del tema. */
function applyThemeSeo(clip, theme, meta) {
  const seo = themeSeo(theme);
  const hook = clip.hook || clip.title || "";

  let hashtags = Array.isArray(clip.hashtags) ? clip.hashtags.filter(Boolean) : [];
  for (const h of seo.hashtags) {
    if (hashtags.length >= 6) break;
    if (!hashtags.some((x) => x.toLowerCase() === h.toLowerCase())) hashtags.push(h);
  }

  const tags = clip.tags || {};
  for (const key of ["identity", "conflict", "format"]) {
    const arr = Array.isArray(tags[key]) ? tags[key] : [];
    tags[key] = arr.length ? arr : [...(seo.tags[key] || [])];
  }
  tags.protagonists = Array.isArray(tags.protagonists) ? tags.protagonists : [];
  if (!tags.identity.length) tags.identity = [...seo.tags.identity];
  clip.tags = tags;

  const desc = String(clip.description || "").trim();
  if (!desc) {
    clip.description =
      `${hook}.\n\n` +
      `Clip de ${meta?.uploader ? `${meta.uploader} ` : ""}"${meta?.title || "video original"}". ` +
      `Mira el momento completo y deja tu opinion en los comentarios.\n\n` +
      hashtags.join(" ");
  } else if (!/#\w/.test(desc)) {
    clip.description = `${desc}\n\n${hashtags.join(" ")}`;
  }

  clip.hashtags = hashtags.slice(0, 8);
  clip.link = timestampLink(meta?.webpageUrl || meta?.url, clip.start);
  clip.theme = theme;
  return clip;
}

function detectTheme(meta, context = "") {
  const text = `${meta.title || ""} ${meta.uploader || ""} ${meta.description || ""} ${context}`.toLowerCase();

  const themes = {
    trading: ["trading", "gráfico", "grafico", "vela", "velas", "soporte", "resistencia", "mt5", "trader", "precio", "compra", "venta", "stop loss", "take profit", "patrón", "patron", "indicador", "cecha", "cecha japonesa"],
    frutinovelas: ["frutinovela", "fruta", "telenovela", "drama", "infidelidad", "traicion", "mentira", "secreto", "novela", "chisme", "pelea", "grito", "llanto"],
    deportes: ["futbol", "fútbol", "soccer", "deporte", "deportes", "gol", "goles", "partido", "cancha", "balón", "balon", "tenis", "nba", "nfl", "beisbol", "béisbol", "atletismo", "boxeo", "ufc", "formula 1", "fórmula 1", "seleccion", "selección"],
    videogames: ["videojuego", "juego", "gaming", "partida", "nivel", "boss", "gameplay", "stream", "fortnite", "minecraft", "call of duty", "fifa", "ea sports", "roblox"],
    podcast: ["podcast", "entrevista", "hablante", "invitado", "conversacion", "charla", "testimonio", "historia", "relato"],
    horror: ["terror", "paranormal", "fantasma", "susto", "miedo", "escalofrio", "misterio", "oculto"],
    gamers: ["gamer", "jugador", "partida", "live", "directo", "comentario"],
  };

  for (const [theme, keywords] of Object.entries(themes)) {
    if (keywords.some((k) => text.includes(k))) return theme;
  }
  return "general";
}

/** Instrucciones específicas del SYSTEM_PROMPT por temática. */
function themeInstructions(theme) {
  const base = `- Elige momentos AUTOCONTENIDOS: gancho claro al inicio y cierre de idea al final. Nada que empiece o termine a mitad de frase.
- No repitas clips ni los solapes. Cada clip debe tener principio, nudo y desenlace propios.
- RETENCION: que el gancho enganche en los primeros 2 segundos (pregunta, dato, tension o promesa) y no decaiga.
- MONETIZACION: prioriza momentos APTOS para anuncios. Evita violencia explicita, desnudos, drogas y lenguaje soez sin silenciar.
- Duracion de cada clip entre 15 y 70 segundos.
- No inventes hechos, nombres ni tiempos. Usa solo lo que aparece en la transcripcion.`;

  const specific = {
    trading: `- Tema: TRADING / FINANZAS. El foco es el GRAFICO y el CURSOR del mouse, NO el rostro.
- No recortes el grafico hasta dejarlo ilegible. Mantén el precio, las velas y los niveles visibles.
- Si hay rostro de webcam en una esquina, usalo en un panel pequeño arriba; el grafico ocupa el resto.
- Prioriza: puntos de entrada/salida, roturas de soporte/resistencia, patrones de velas, senales de compra/venta.`,
    frutinovelas: `- Tema: FRUTINOVELA / DRAMA. El foco son los PERSONAJES y sus reacciones.
- NO acerques demasiado la camara: mantén el rostro con espacio alrededor para que se vea la expresion completa y el contexto.
- Prioriza: momentos de revelacion, enfrentamientos, llanto, gritos, giros inesperados, confesiones.
- Cada clip debe contar una mini-historia con inicio, conflicto y cierre emocional.`,
    deportes: `- Tema: DEPORTES / FUTBOL. El foco es la JUGADA y la reaccion.
- Mantén la accion completa en pantalla: no recortes tanto que pierdas el balon, la jugada o el contexto de la cancha.
- Prioriza: goles, atajadas, jugadas individuales, faltas polemicas, celebraciones, jugadas decisivas y momentos de tension.
- Cada clip debe mostrar una jugada completa (inicio de la accion y su desenlace).`,
    videogames: `- Tema: VIDEOJUEGOS / GAMING. El foco es la ACCION en pantalla, no el rostro.
- Usa el video completo (pantalla) sin recortar zonas importantes del juego.
- Prioriza: jugadas epicas, muertes graciosas, bugs, victorias, momentos de tension, reacciones del jugador.`,
    podcast: `- Tema: PODCAST / ENTREVISTA. El foco es el HABLANTE ACTIVO.
- Sigue al rostro de quien habla en cada momento; cambia al invitado cuando responda.
- Prioriza: citas memorables, historias interesantes, conclusiones, momentos de risa o sorpresa.
- Evita cortar a mitad de frase; deja que la idea se complete.`,
    horror: `- Tema: TERROR / PARANORMAL. El foco es la ATMOSFERA y el SUSTO.
- No recortes tanto que pierdas el contexto de la escena.
- Prioriza: apariciones, ruidos, revelaciones escalofriantes, finales impactantes.`,
    gamers: `- Tema: GAMERS / STREAMING. El foco es el JUGADOR y su reaccion.
- Prioriza: jugadas, rages, victorias, momentos graciosos con la comunidad.`,
  };

  return (specific[theme] || `- Tema: GENERAL. Prioriza emocion, conflicto, revelacion o humor.`) + "\n" + base;
}

const SYSTEM_PROMPT = `Eres un editor senior de clips virales y especialista SEO de video (YouTube Shorts, TikTok, Reels).
Tu trabajo: leer la transcripcion con marcas de tiempo de un video y seleccionar los mejores momentos para clips verticales.
${themeInstructions("general")}
- Devuelve SOLO JSON valido, sin markdown.`;

function buildUserPrompt({ transcript, meta, options, theme }) {
  const nicheHint = theme === "general" ? "Detecta el nicho segun el contenido." : `El nicho ya se sabe: ${theme}. Aplica las reglas de ese tema.`;

  return `VIDEO: ${meta.title || "(sin titulo)"}
CANAL / AUTOR: ${meta.uploader || "(desconocido)"}
DESCRIPCION ORIGINAL: ${(meta.description || "").slice(0, 600) || "(vacia)"}
CONTEXTO EXTRA DEL USUARIO: ${options.context || "(ninguno)"}
TEMA DETECTADO: ${theme}
${nicheHint}

TRANSCRIPCION CON TIEMPOS (formato [segundo] texto):
${transcript}

TAREA:
1. Confirma o corrige el nicho y el tono del contenido.
2. Selecciona los ${options.count} mejores momentos para clips (si hay menos momentos buenos, devuelve los que haya).
3. Cada clip debe ser AUTOCONTENIDO: gancho claro al inicio y cierre al final. Ningún clip entrecortado o sin sentido.
4. Para cada clip genera su paquete SEO completo en espanol neutro.

RESPONDE EXACTAMENTE CON ESTE JSON:
{
  "niche": "nicho detectado en pocas palabras",
  "tone": "tono dominante",
  "channelWarning": null o "advertencia breve si el tema no encaja con el canal",
  "theme": "${theme}",
  "clips": [
    {
      "start": 12.4,
      "end": 48.9,
      "score": 0-100,
      "hook": "frase textual o parafrasis corta del gancho en los primeros 3s",
      "reason": "por que este clip retiene y se comparte",
      "title": "titulo principal <= 65 caracteres",
      "titles": ["opcion SEO directa", "opcion gancho emocional", "opcion capitulo/compilacion"],
      "description": "parrafo gancho de 2-3 lineas con palabras clave naturales, saltos de linea \\n, CTA breve para comentar/suscribir y al final una linea con 4-6 hashtags",
      "hashtags": ["#ejemplo1", "#ejemplo2", "#ejemplo3", "#ejemplo4"],
      "tags": {
        "identity": ["3-4 etiquetas del nicho/formato"],
        "protagonists": ["2-4 protagonistas, personajes, juegos o entidades del clip"],
        "conflict": ["2-4 etiquetas de conflicto/tema/accion"],
        "format": ["2-3 etiquetas de formato (shorts, viral, etc.)"]
      }
    }
  ]
}
Los tiempos deben corresponder a la transcripcion. No repitas clips ni los solapes.`;
}

function compactTranscript(segments, maxChars = Number(process.env.LLM_MAX_TRANSCRIPT_CHARS) || 10000) {
  const lineFor = (seg) => `[${seg.start.toFixed(1)}] ${seg.text.replace(/\s+/g, " ").trim()}`;

  let lines = segments.map(lineFor);
  if (lines.join("\n").length <= maxChars) return lines.join("\n");

  // Fusiona segmentos en bloques de ~6 s
  const merged = [];
  let bucket = null;
  for (const seg of segments) {
    if (!bucket || seg.start - bucket.start > 6) {
      if (bucket) merged.push(bucket);
      bucket = { start: seg.start, end: seg.end, text: seg.text };
    } else {
      bucket.end = seg.end;
      bucket.text += " " + seg.text;
    }
  }
  if (bucket) merged.push(bucket);
  lines = merged.map(lineFor);

  // Si aun es demasiado largo, muestrea de forma uniforme TODO el video
  const total = lines.join("\n").length;
  if (total > maxChars) {
    const keep = Math.max(20, Math.floor(lines.length * (maxChars / total)));
    const step = lines.length / keep;
    const sampled = [];
    for (let i = 0; i < keep; i++) sampled.push(lines[Math.min(lines.length - 1, Math.floor(i * step))]);
    lines = sampled;
  }

  return lines.join("\n").slice(0, maxChars);
}

async function callLLM(messages, log = () => {}) {
  const trimSlash = (u) => (u || "").replace(/\/+$/, "");
  // Cadena de endpoints: principal y respaldo opcional (LLM_FALLBACK_*).
  // Caso tipico: principal = Groq (se agota su cuota TPM/TPD) y respaldo =
  // FreeLLMAPI local, o al reves. Si uno devuelve 429/5xx se pasa al otro
  // en vez de esperar minutos y tirar el trabajo a la seleccion local.
  const endpoints = [];
  if (config.llm.apiKey && config.llm.baseUrl) {
    endpoints.push({ name: config.llm.model || "principal", baseUrl: trimSlash(config.llm.baseUrl), apiKey: config.llm.apiKey, model: config.llm.model });
  }
  const fb = config.llm.fallback || {};
  if (fb.apiKey && fb.baseUrl) {
    const dup = endpoints.some((e) => e.baseUrl === trimSlash(fb.baseUrl));
    if (!dup) endpoints.push({ name: fb.model || "respaldo", baseUrl: trimSlash(fb.baseUrl), apiKey: fb.apiKey, model: fb.model || config.llm.model });
  }
  if (!endpoints.length) return null;

  const maxTokens = Number(config.llm.maxTokens) || 0;
  let lastError;

  for (const ep of endpoints) {
    let useResponseFormat = true;
    let useMaxTokens = maxTokens > 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 180000);
      try {
        const body = {
          model: ep.model,
          temperature: 0.5,
          messages,
        };
        if (useResponseFormat) body.response_format = { type: "json_object" };
        if (useMaxTokens) body.max_tokens = maxTokens;

        const res = await fetch(`${ep.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${ep.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (res.ok) {
          const data = await res.json();
          return parseJsonLoose(data.choices?.[0]?.message?.content || "");
        }

        const text = await res.text().catch(() => "");
        lastError = new Error(`IA respondio ${res.status}: ${text.slice(0, 300)}`);

        // Algunos proveedores gratuitos (via router) rechazan
        // response_format: reintentar UNA vez sin el, en el mismo endpoint.
        if (res.status === 400 && /response_format|max_tokens|max_completion/i.test(text) && (useResponseFormat || useMaxTokens)) {
          if (useResponseFormat && /response_format/i.test(text)) useResponseFormat = false;
          if (useMaxTokens && /max_tokens|max_completion/i.test(text)) useMaxTokens = false;
          log(`IA (${ep.name}) no acepto el formato estricto; reintentando sin el...`);
          continue;
        }

        const retryable = res.status === 429 || res.status === 408 || res.status >= 500;
        if (!retryable) break;

        const retryAfter = Number(res.headers.get("retry-after"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(15000, retryAfter * 1000)
          : Math.min(15000, 3000 * Math.pow(2, attempt));
        log(`Limite de la IA alcanzado (${res.status}, ${ep.name}). Reintentando en ${Math.round(waitMs / 1000)}s...`);
        await new Promise((r) => setTimeout(r, waitMs));
      } catch (err) {
        lastError = err;
        if (attempt === 1) break;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      } finally {
        clearTimeout(timer);
      }
    }
    if (endpoints.length > 1) {
      log(`Cambiando al IA de respaldo (${endpoints[endpoints.length - 1].name})...`);
    }
  }
  throw lastError;
}

function parseJsonLoose(text) {
  if (!text) return null;
  const cleaned = text.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {}
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(cleaned.slice(start, end + 1)); } catch {}
  }
  return null;
}

/* ---------------- Fallback local sin IA ---------------- */

const HOOK_WORDS = /\b(increible|nunca|jamas|secreto|error|verdad|mentira|peligro|mejor|peor|gratis|dinero|traicion|increible|brutal|epico|locura|problema|porque|resulta|al final|de repente|ojo|atencion|nadie|todos|exclusivo)\b/gi;

function heuristicClips(segments, options, duration) {
  const fixed = Math.max(0, Number(options.fixedSeconds) || 0);
  const maxS = Math.min(options.maxSeconds || config.defaults.maxClipSeconds, duration);
  const minS = options.minSeconds || config.defaults.minClipSeconds;
  const windows = [];

  for (let i = 0; i < segments.length; i++) {
    if (segments[i].end - segments[i].start > maxS) continue;
    const start = segments[i].start;
    const target = fixed > 0 ? Math.min(fixed, duration - start) : Math.min(maxS, Math.max(minS + 4, 32));
    if (target < Math.min(8, fixed || 8)) continue;
    let j = i;
    while (j + 1 < segments.length && segments[j].end - start < target) j++;
    const end = Math.min(segments[j].end + 0.25, duration, start + target);
    if (end - start < minS && fixed <= 0) continue;
    if (fixed > 0 && end - start < fixed * 0.6) continue;

    const text = segments.slice(i, j + 1).map((s) => s.text).join(" ");
    const words = text.split(/\s+/).filter(Boolean).length;
    const secs = Math.max(1, end - start);
    let score = Math.min(60, Math.round((words / secs) * 18));
    score += Math.min(12, (text.match(/[!?]/g) || []).length * 3);
    score += Math.min(18, (text.match(HOOK_WORDS) || []).length * 4);
    score += text.includes("?") ? 5 : 0;

    windows.push({ start, end, score: Math.min(98, score), text });
  }

  windows.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const w of windows) {
    if (picked.length >= options.count) break;
    const overlap = picked.some((p) => {
      const shared = Math.min(w.end, p.end) - Math.max(w.start, p.start);
      return shared > 0.5 * Math.min(w.end - w.start, p.end - p.start);
    });
    if (!overlap) picked.push(w);
  }
  picked.sort((a, b) => a.start - b.start);

  return picked.map((w) => {
    const first = w.text.split(/\s+/).slice(0, 12).join(" ");
    const clean = first.replace(/[^\p{L}\p{N}\s#]/gu, "").trim();
    return {
      start: round(w.start),
      end: round(w.end),
      score: w.score,
      hook: clean,
      reason: "Seleccion local por densidad de palabras y carga emocional (sin IA).",
      title: clean.slice(0, 65),
      titles: [clean.slice(0, 65), `Esto paso: ${clean.slice(0, 50)}`, `Mejores momentos: ${clean.slice(0, 48)}`],
      description: `${clean}.\n\nDeja tu opinion en los comentarios y suscribete para mas.\n\n#shorts #viral #clip`,
      hashtags: ["#shorts", "#viral", "#clip"],
      tags: {
        identity: ["clips", "shorts", "mejores momentos"],
        protagonists: [],
        conflict: ["momentos virales"],
        format: ["shorts", "vertical"],
      },
      retention: computeRetention({ hook: clean, title: clean, score: w.score, duration: w.end - w.start }),
      monetization: computeMonetization(w.text),
    };
  });
}

/* ---------------- Ajuste a limites reales de palabra/frase ---------------- */

/**
 * "Snap" de los cortes a los limites reales del habla para que la IA no corte
 * a mitad de palabra ni deje silencios muertos. Esta es la diferencia de calidad:
 * el clip empieza justo cuando arranca la frase y termina al cerrarla.
 */
function refineBoundaries(clips, words, segments, duration, fixedSeconds = 0) {
  if (!Array.isArray(words) || !words.length) return clips;

  const w = words
    .filter((x) => x && Number.isFinite(x.start) && Number.isFinite(x.end) && x.word)
    .map((x) => ({ start: x.start, end: x.end, word: x.word }))
    .sort((a, b) => a.start - b.start);
  if (!w.length) return clips;

  const segEnds = (segments || [])
    .filter((s) => Number.isFinite(s.end))
    .map((s) => s.end)
    .sort((a, b) => a - b);

  const snapStart = (t) => {
    // Palabra cuyo inicio cae justo antes o en t (evita cortar la primera palabra)
    let best = null;
    for (const x of w) {
      if (x.start <= t + 0.4) best = x;
      else break;
    }
    if (!best) best = w[0];
    return Math.max(0, best.start - 0.08);
  };

  const snapEnd = (t) => {
    // Preferir el final de una frase completa dentro de +/-2 s
    let bestSeg = null;
    for (const e of segEnds) {
      if (Math.abs(e - t) <= 2 && (!bestSeg || Math.abs(e - t) < Math.abs(bestSeg - t))) bestSeg = e;
    }
    if (bestSeg !== null) return Math.min(duration, bestSeg + 0.15);

    // Si no, cerrar la palabra mas cercana (sin cortarla)
    let best = null;
    for (const x of w) {
      if (x.end <= t + 2 && x.end >= t - 2) {
        if (!best || Math.abs(x.end - t) < Math.abs(best.end - t)) best = x;
      }
    }
    if (best) return Math.min(duration, best.end + 0.28);
    return t;
  };

  const minS = 8;
  const maxS = 90;

  return clips.map((clip) => {
    let start = snapStart(clip.start);
    let end;
    if (fixedSeconds > 0) {
      // Duracion uniforme: terminar lo mas cerca posible del objetivo, cerrando
      // en palabra completa (tolerancia +-0.9 s, no corta a mitad de frase).
      const target = Math.min(duration, start + fixedSeconds);
      end = snapEnd(target);
      if (Math.abs(end - target) > 0.9) end = target;
      if (end - start < Math.min(6, fixedSeconds * 0.6)) return clip;
    } else {
      end = snapEnd(clip.end);
    }

    // No encoger demasiado ni pasarse del maximo
    if (clip.end - start < minS) start = Math.max(0, clip.start);
    if (end - start > maxS) end = start + maxS;
    if (end - start < 6) return clip;

    return { ...clip, start: round(start), end: round(end) };
  });
}

function round(n) {
  return Math.round(n * 10) / 10;
}

/* ---------------- Normalizacion ---------------- */

// Términos que suelen disparar límites de monetización (AdSense/YouTube/TikTok).
const MONETIZATION_RISK = [
  "muerte", "matar", "muerto", "sangre", "arma", "disparo", "disparos", "violación", "violacion",
  "sexo", "porno", "desnudo", "desnuda", "droga", "drogas", "cocaína", "cocaina", "suicidio",
  "nazi", "racismo", "insulto", "grosería", "groseria", "puta", "mierda", "coño", "joder",
  "balacera", "masacre", "tortura", "secuestro",
];

/* Devuelve el texto hablado dentro de un rango (para revisar monetizacion real). */
function clipSpeechText(segments, start, end) {
  if (!Array.isArray(segments) || !segments.length) return "";
  return segments
    .filter((s) => s.end > start && s.start < end)
    .map((s) => s.text || "")
    .join(" ")
    .slice(0, 4000);
}

function computeMonetization(text) {
  const t = String(text || "").toLowerCase();
  const found = MONETIZATION_RISK.filter((w) => t.includes(w));
  const tips = [
    "Añade tu propio comentario/edición/valor para evitar la política de 'contenido reutilizado'.",
    "Usa música con licencia (la de la app o sin copyright); evita música comercial detectada.",
    "No incluyas violencia explícita, desnudos ni lenguaje soez sin silenciar (bleep).",
  ];
  if (found.length) {
    tips.unshift("Se detectaron términos sensibles (" + found.slice(0, 4).join(", ") + "): considera silenciarlos (bleep) para no perder monetización.");
  }
  return { safe: found.length === 0, riskWords: found, tips };
}

function computeRetention({ hook, title, score, duration }) {
  const h = String(hook || "").toLowerCase();
  let r = 58;
  if (/[0-9]/.test(h)) r += 8;
  if (h.includes("?")) r += 7;
  if (/(nunca|nadie|todo|secreto|error|esto|c[oó]mo|por qu[eé]|incre[ií]ble|brutal|mejor|peor|gratis|atenci[oó]n)/.test(h)) r += 10;
  const tl = String(title || "").length;
  if (tl > 10 && tl <= 65) r += 5;
  r += Math.round(((Number(score) || 70) - 70) * 0.4);
  const d = Number(duration) || 0;
  if (d >= 20 && d <= 45) r += 8;
  else if (d > 60) r -= 8;
  else if (d < 15) r -= 5;
  return Math.max(0, Math.min(100, Math.round(r)));
}

function normalizeClips(raw, { duration, options, segments = [] }) {
  const fixed = Math.max(0, Number(options.fixedSeconds) || 0);
  const maxS = Math.min(options.maxSeconds || config.defaults.maxClipSeconds, duration);
  const minS = options.minSeconds || config.defaults.minClipSeconds;
  const clips = [];

  for (const c of Array.isArray(raw) ? raw : []) {
    let start = Number(c.start);
    let end = Number(c.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    start = Math.max(0, start);
    end = Math.min(duration, end);
    if (fixed > 0) {
      // Misma duracion para todos los clips: se fuerza la ventana al objetivo.
      end = Math.min(duration, start + fixed);
      if (end - start < Math.min(8, fixed * 0.6)) continue;
    } else {
      if (end - start < 8) continue;
      if (end - start > maxS) end = start + maxS;
      if (end - start < minS) continue;
    }

    const tags = c.tags || {};
    const hook = String(c.hook || "").slice(0, 240);
    const title = String(c.title || "").slice(0, 100);
    const score = Math.max(0, Math.min(100, Math.round(Number(c.score) || 70)));
    const description = String(c.description || "");
    clips.push({
      start: round(start),
      end: round(end),
      score,
      hook,
      reason: String(c.reason || "").slice(0, 400),
      title,
      titles: (Array.isArray(c.titles) ? c.titles : []).map((t) => String(t).slice(0, 100)).slice(0, 3),
      description,
      hashtags: (Array.isArray(c.hashtags) ? c.hashtags : []).map(normalizeHashtag).filter(Boolean).slice(0, 8),
      tags: {
        identity: asTagArray(tags.identity),
        protagonists: asTagArray(tags.protagonists),
        conflict: asTagArray(tags.conflict),
        format: asTagArray(tags.format),
      },
      retention: computeRetention({ hook, title, score, duration: end - start }),
      monetization: computeMonetization(
        `${hook} ${title} ${description} ${(Array.isArray(c.titles) ? c.titles : []).join(" ")} ${clipSpeechText(
          segments,
          start,
          end
        )}`
      ),
    });
  }

  clips.sort((a, b) => a.start - b.start);
  return clips.slice(0, options.count);
}

function asTagArray(v) {
  if (!Array.isArray(v)) return [];
  return v.map((t) => String(t).toLowerCase().trim().replace(/^#/, "")).filter(Boolean).slice(0, 6);
}

function normalizeHashtag(h) {
  const clean = String(h).trim();
  if (!clean) return "";
  return clean.startsWith("#") ? clean : `#${clean.replace(/\s+/g, "")}`;
}

function consolidateTags(tags) {
  const blocks = [
    ["Identidad", tags.identity],
    ["Protagonistas", tags.protagonists],
    ["Conflicto", tags.conflict],
    ["Formato", tags.format],
  ];
  const seen = new Set();
  const ordered = [];
  for (const [, list] of blocks) {
    for (const t of list) {
      if (!seen.has(t)) { seen.add(t); ordered.push(t); }
    }
  }
  return {
    blocks: blocks.map(([name, list]) => ({ name, tags: list })),
    joined: ordered.join(", "),
  };
}

/**
 * Analiza la transcripcion y devuelve nicho, advertencia y clips con SEO.
 */
async function analyze({ segments, words, meta, options, duration, log = () => {} }) {
  const transcript = compactTranscript(segments);
  const opts = { ...config.defaults, ...options };
  // La UI envia "clips"; el analizador usa "count". Sin este mapeo se generaban
  // TODOS los momentos detectados en lugar de los N solicitados.
  opts.count = Math.min(12, Math.max(1, Number(options.count || options.clips || config.defaults.clips) || 5));

  // Detectar la tematica para aplicar instrucciones específicas
  const theme = detectTheme(meta, options.context);

  const finalize = (payload) => {
    let clips = refineBoundaries(payload.clips, words, segments, duration, opts.fixedSeconds);
    clips = dedupeClips(clips);
    clips = clips.map((c) => applyThemeSeo(c, theme, meta));
    return { ...payload, clips };
  };

  const systemPrompt = themeInstructions(theme) + "\n- Devuelve SOLO JSON valido, sin markdown.";

  if (config.llm.apiKey) {
    try {
      log("Analizando momentos virales con IA...");
      const raw = await callLLM([
        { role: "system", content: systemPrompt },
        { role: "user", content: buildUserPrompt({ transcript, meta, options: opts, theme }) },
      ], log);
      if (raw && Array.isArray(raw.clips) && raw.clips.length) {
        const clips = normalizeClips(raw.clips, { duration, options: opts, segments });
        if (clips.length) {
          log(`IA seleciono ${clips.length} clips (tema: ${theme}).`);
          return finalize({
            niche: String(raw.niche || theme).slice(0, 120),
            tone: String(raw.tone || "").slice(0, 120),
            theme,
            channelWarning: raw.channelWarning ? String(raw.channelWarning).slice(0, 400) : null,
            provider: "ia",
            clips,
          });
        }
      }
      log("La IA no devolvio clips validos. Usando seleccion local...");
    } catch (err) {
      log(`Aviso IA: ${err.message}. Usando seleccion local...`);
    }
  } else {
    log("Sin clave de IA configurada. Usando seleccion local por reglas...");
  }

  const clips = heuristicClips(segments, opts, duration);
  log(`Seleccion local genero ${clips.length} clips (tema: ${theme}).`);
  return finalize({
    niche: theme,
    tone: "",
    theme,
    channelWarning: null,
    provider: "local",
    clips,
  });
}

/** Elimina solapamientos dejando los clips ordenados en el tiempo. */
function dedupeClips(clips) {
  const sorted = clips.slice().sort((a, b) => a.start - b.start);
  const out = [];
  for (const clip of sorted) {
    const prev = out[out.length - 1];
    if (prev && clip.start < prev.end - 0.5) {
      // Recorta el inicio del nuevo para que no repita el anterior
      if (prev.end + 1 < clip.end) {
        out.push({ ...clip, start: round(prev.end + 0.4) });
      }
      continue;
    }
    out.push(clip);
  }
  return out;
}

module.exports = { analyze, consolidateTags, timestampLink, themeSeo };
