/* Ollama-assisted features, each with a fallback that needs no model.

   Every function takes `ask`: (prompt, { seed, temperature }) => object | null.
   The server passes a llama3.2 JSON-mode call (server/assist.mjs); passing
   null — Ollama off, switched off in Settings, or unreachable — goes straight
   to the deterministic fallback. Model output is never trusted as-is: every
   field is validated, clamped and, if unusable, replaced from the fallback.
   Nothing here throws, so a cover always completes.

   Each result carries `source`: "ollama" when the model's answer was used,
   "fallback" when it was not. */

import { contrastRatio, ensureContrast, hueDistance, isHex, mixHex } from "./color.mjs";
import { fallbackArtPrompt } from "./sources.mjs";
import { sanitizeOverrides } from "./cover.mjs";

const str = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const words = (s) => String(s || "").trim().split(/\s+/).filter(Boolean).length;
const firstSentences = (text, n = 2, max = 600) =>
  (String(text || "").replace(/\s+/g, " ").match(/[^.!?]+[.!?]+/g) || [String(text || "")]).slice(0, n).join(" ").trim().slice(0, max);

async function tryAsk(ask, prompt, opts) {
  if (!ask) return null;
  try {
    const out = await ask(prompt, opts);
    return out && typeof out === "object" ? out : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------ a. shelf description */

export function fallbackShelfDescription(name, games = []) {
  const shelf = str(name, 80) || "This shelf";
  const list = games.filter(Boolean).slice(0, 3);
  if (!list.length) return `${shelf}: a personal shelf of PS5 and PS4 games, printed and kept together.`;
  const named = list.length === 1 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
  const more = games.length > list.length ? `, plus ${games.length - list.length} more` : "";
  return `${shelf}: a personal shelf with ${named}${more}.`;
}

/** 1–2 sentences from the shelf name and its games. */
export async function shelfDescription({ name, games = [] }, ask) {
  const out = await tryAsk(
    ask,
    `Write a 1-2 sentence description for a shelf of video game case inserts.
Shelf name: ${str(name, 80)}
Games on it: ${games.slice(0, 20).join(", ") || "none yet"}
Warm, specific, no marketing superlatives, no emoji, max 40 words.
Return ONLY JSON: {"description":"..."}`,
    { temperature: 0.7 }
  );
  const text = str(out?.description, 300);
  const sentences = (text.match(/[.!?](\s|$)/g) || []).length;
  if (text && words(text) >= 4 && words(text) <= 60 && sentences <= 3) return { description: text, source: "ollama" };
  return { description: fallbackShelfDescription(name, games), source: "fallback" };
}

/* ------------------------------------------------------- b. back-cover text */

export const COPY_PARTS = ["tagline", "blurb", "features"];

/** Deterministic back-cover text from RAWG data (the renderer's own fallbacks). */
export function fallbackCopy(meta = {}) {
  const genres = Array.isArray(meta.genres) ? meta.genres : [];
  const year = meta.released ? String(meta.released).slice(0, 4) : "";
  const tagline = [genres.slice(0, 2).join(" · ").toUpperCase(), year].filter(Boolean).join(" · ") || str(meta.name, 60).toUpperCase();
  const blurb =
    firstSentences(meta.description, 4, 640) ||
    `${meta.name || "This game"}${year ? `, released ${year}` : ""}${genres.length ? `. ${genres.join(", ")}.` : "."}`;
  const features = [...genres.slice(0, 3), year ? `Released ${year}` : null, meta.metacritic ? `Metacritic ${meta.metacritic}` : null]
    .filter(Boolean)
    .slice(0, 4);
  return { tagline, blurb, features: features.length >= 3 ? features : [...features, "Single player", "Personal edition"].slice(0, Math.max(3, features.length)) };
}

function cleanCopyPart(part, value) {
  // Over-long answers are rejected, not truncated: a cut-off line would print.
  if (part === "tagline") {
    const t = str(value, 200);
    return t && t.length <= 80 && words(t) <= 10 ? t : null;
  }
  if (part === "blurb") {
    const b = str(value, 900);
    return words(b) >= 40 && words(b) <= 120 ? b : null; // asked for 60–90; tolerate a little drift
  }
  const list = (Array.isArray(value) ? value : String(value || "").split("\n")).map((f) => str(f, 60)).filter((f) => f && words(f) <= 8);
  return list.length >= 3 ? list.slice(0, 4) : null;
}

/**
 * Tagline, a 60–90 word blurb and 3–4 bullets in one call. With `part`, only
 * that part is replaced (a new seed gives new wording); the rest of `current`
 * is kept. Any part the model gets wrong is filled from the fallback.
 */
export async function backCopy(meta, ask, { part = null, current = null, seed } = {}) {
  const fb = fallbackCopy(meta);
  const out = await tryAsk(
    ask,
    `Write back-cover text for a game case insert, using only these facts.
Game: ${meta.name}
Genres: ${(meta.genres || []).join(", ") || "unknown"}
Released: ${meta.released || "unknown"}
Publisher: ${meta.publisher || "unknown"}
Description: ${String(meta.description || "").slice(0, 1200)}
${part ? `Focus on a fresh ${part === "features" ? "set of feature bullets" : part}; vary the wording.\n` : ""}Return ONLY JSON:
{"tagline":"under 8 words","blurb":"60-90 words, present tense, second person, no marketing superlatives","features":["3 or 4 lines, max 6 words each"]}`,
    { seed, temperature: Number.isInteger(seed) && seed > 0 ? 0.95 : 0.7 }
  );
  const base = current && typeof current === "object" ? { ...fb, ...current } : fb;
  const result = {};
  const sources = {};
  for (const p of COPY_PARTS) {
    if (part && p !== part) {
      result[p] = base[p];
      sources[p] = "kept";
      continue;
    }
    const v = cleanCopyPart(p, out?.[p]);
    result[p] = v ?? (part ? fb[p] : fb[p]);
    sources[p] = v ? "ollama" : "fallback";
  }
  const asked = part ? [part] : COPY_PARTS;
  const source = asked.every((p) => sources[p] === "ollama") ? "ollama" : "fallback";
  return { ...result, source, parts: sources };
}

/* --------------------------------------------------------- c. mood colour */

/** Genre → mood word and a starting colour. The no-model path. */
const GENRE_MOODS = [
  [/horror|survival/i, "grim", "#4A1E24"],
  [/shooter|war|military/i, "gritty", "#3B4231"],
  [/racing|arcade|music/i, "neon", "#5B1F8C"],
  [/rpg|role/i, "epic", "#5A3A12"],
  [/strategy|tactic/i, "measured", "#24405A"],
  [/simulation|farming|casual/i, "pastoral", "#2F5A2E"],
  [/puzzle/i, "calm", "#1F4E5F"],
  [/platformer|family|kids/i, "bright", "#1B4F9C"],
  [/fighting|sports/i, "bold", "#8C1F1F"],
  [/adventure/i, "wild", "#1E5248"],
  [/action/i, "kinetic", "#8A2B16"],
  [/indie/i, "quirky", "#6A2C70"],
];

export function fallbackMood(meta = {}) {
  const genres = (meta.genres || []).join(" ");
  const hit = GENRE_MOODS.find(([re]) => re.test(genres));
  return hit ? { mood: hit[1], colour: hit[2] } : { mood: "classic", colour: "#1B3A93" };
}

/**
 * Reconcile a mood colour with the colour sampled from the art, then make
 * white band/spine text readable. A mood colour that clashes with the art
 * (hues more than 90° apart) is pulled halfway towards it.
 */
export function reconcileColour(colour, artColour) {
  let c = isHex(colour) ? colour.toUpperCase() : "#1B3A93";
  let adjusted = false;
  if (isHex(artColour) && hueDistance(c, artColour) > 90) {
    c = mixHex(c, artColour, 0.5);
    adjusted = true;
  }
  const readable = ensureContrast(c);
  return { colour: readable, adjusted: adjusted || readable !== c, contrast: Math.round(contrastRatio(readable, "#FFFFFF") * 10) / 10 };
}

/** llama3.2 picks a mood word and band/spine colour; checked against the art and for contrast. */
export async function moodColour(meta, ask, { artColour = null } = {}) {
  const out = await tryAsk(
    ask,
    `Pick the visual mood of this game for a case insert.
Game: ${meta.name}
Genres: ${(meta.genres || []).join(", ") || "unknown"}
Description: ${String(meta.description || "").slice(0, 600)}
Return ONLY JSON: {"mood":"one lowercase word like grim, neon, pastoral, epic","colour":"#RRGGBB band colour that suits the mood, dark enough for white text"}`,
    { temperature: 0.5 }
  );
  const mood = str(out?.mood, 20).toLowerCase();
  const fb = fallbackMood(meta);
  const fromModel = /^[a-z-]{3,20}$/.test(mood) && isHex(out?.colour);
  const picked = fromModel ? { mood, colour: out.colour } : fb;
  const checked = reconcileColour(picked.colour, artColour);
  return { mood: picked.mood, colour: checked.colour, contrast: checked.contrast, adjusted: checked.adjusted, artColour: artColour || null, source: fromModel ? "ollama" : "fallback" };
}

/* --------------------------------------------------------- d. QC explainer */

const flip = (anchor) => (anchor === "bottom" ? "top" : "bottom");
const label = { titleAnchor: "Title position", titleSize: "Title size", zoom: "Zoom", offX: "Offset X", offY: "Offset Y", titleAlign: "Title alignment" };

/** A rule per QC issue: one plain sentence and, when an override can fix it, that override. */
export function fallbackExplain(issues = [], cfg = {}) {
  const has = (code) => issues.find((i) => i.code === code);
  const anchor = cfg.titleAnchor === "bottom" ? "bottom" : "top";
  if (has("title_contrast") || has("v_contrast") || has("v_legible")) {
    return { sentence: `The title sits on a bright, busy part of the art; try Title position: ${flip(anchor)}.`, fix: { titleAnchor: flip(anchor) } };
  }
  if (has("v_clipped")) {
    const size = Math.max(7, Math.round((Number(cfg.titleSize) || 15) - 3));
    return { sentence: `The title looks clipped at an edge; try a smaller title (${size} mm).`, fix: { titleSize: size } };
  }
  if (has("v_crop")) return { sentence: "The main subject is cropped; try zooming out to fit more of the art.", fix: { zoom: 1, offX: 0, offY: 0 } };
  if (has("landscape") || has("low_res")) {
    return { sentence: "The front art is a wide or low-resolution image, so it prints soft or heavily cropped; Run again to try the next-best art.", fix: null };
  }
  if (has("no_shots")) return { sentence: "There are no screenshots on the back panel; Run again to fetch different art.", fix: null };
  if (has("thin_blurb") || has("long_blurb")) return { sentence: "The back-cover text is the wrong length; regenerate the blurb on the game screen.", fix: null };
  if (has("spine_long")) return { sentence: "The title is long, so the spine text is small; that is expected for long titles.", fix: null };
  if (has("match")) return { sentence: "RAWG matched a slightly different title; check it is the right game before printing.", fix: null };
  if (issues.length) return { sentence: issues[0].msg, fix: null };
  return { sentence: "No problems found.", fix: null };
}

/**
 * QC issues plus llava's notes → one plain sentence with a suggested fix. The
 * fix may only use whitelisted, clamped review overrides; anything else is dropped.
 */
export async function explainQc({ issues = [], cfg = {}, title = "" }, ask) {
  const fb = fallbackExplain(issues, cfg);
  if (!issues.length) return { ...fb, source: "fallback" };
  const out = await tryAsk(
    ask,
    `A printed game cover for "${str(title, 80)}" failed some checks. Explain the main problem to a non-designer in ONE plain sentence (max 25 words) and suggest one fix.
Checks: ${issues.map((i) => `${i.code}: ${i.msg}`).join(" | ")}
Current settings: title position ${cfg.titleAnchor || "top"}, title size ${cfg.titleSize || 15} mm, zoom ${cfg.zoom || 1}.
The only fixes you may suggest: titleAnchor ("top" or "bottom"), titleSize (7-26), zoom (1-2.5), offX/offY (-30 to 30), titleAlign ("left" or "center"), or none.
Return ONLY JSON: {"sentence":"...","fix":{"titleAnchor":"bottom"} or null}`,
    { temperature: 0.2 }
  );
  const sentence = str(out?.sentence, 220);
  const fix = out?.fix && typeof out.fix === "object" ? sanitizeOverrides(pick(out.fix, ["titleAnchor", "titleSize", "zoom", "offX", "offY", "titleAlign"])) : null;
  if (sentence && words(sentence) >= 4 && words(sentence) <= 40) {
    return { sentence, fix: fix && Object.keys(fix).length ? fix : fb.fix, source: "ollama" };
  }
  return { ...fb, source: "fallback" };
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

export const fixLabel = (fix) =>
  fix ? Object.entries(fix).map(([k, v]) => `${label[k] || k}: ${v}`).join(", ") : "";

/* ------------------------------------------------------- e. art prompt ideas */

export function fallbackArtIdeas(meta = {}) {
  const base = fallbackArtPrompt(meta);
  const genres = (meta.genres || []).join(" and ").toLowerCase() || "adventure";
  return [
    base,
    `A sweeping landscape from the world of ${meta.name}: tiny figure, vast ${genres} setting, low sun, atmospheric haze, deep shadows in the top third.`,
    `A single symbolic object that sums up ${meta.name}, lit dramatically on a dark textured background, rich colour, painterly detail.`,
  ];
}

/** Three different AI-art prompts. Always returns exactly three. */
export async function artIdeas(meta, ask, { seed } = {}) {
  const out = await tryAsk(
    ask,
    `Write three DIFFERENT image-generation prompts for the front of a game case: one character focus, one landscape, one symbolic object.
Game: ${meta.name}
Genres: ${(meta.genres || []).join(", ") || "unknown"}
Description: ${String(meta.description || "").slice(0, 800)}
Each 30-70 words: subject, setting, lighting, palette. No text, titles, logos or brand names.
Return ONLY JSON: {"ideas":["...","...","..."]}`,
    { seed, temperature: 0.9 }
  );
  const ideas = (Array.isArray(out?.ideas) ? out.ideas : []).map((i) => str(typeof i === "string" ? i : i?.prompt, 600)).filter((i) => words(i) >= 8);
  const unique = [...new Set(ideas)];
  if (unique.length >= 3) return { ideas: unique.slice(0, 3), source: "ollama" };
  const fb = fallbackArtIdeas(meta);
  return { ideas: [...unique, ...fb].slice(0, 3), source: unique.length ? "ollama" : "fallback" };
}

/* --------------------------------------------------------- f. smart search */

const ABBREVIATIONS = {
  gta: "Grand Theft Auto",
  cod: "Call of Duty",
  rdr: "Red Dead Redemption",
  gow: "God of War",
  tlou: "The Last of Us",
  ff: "Final Fantasy",
  re: "Resident Evil",
  mgs: "Metal Gear Solid",
  ac: "Assassin's Creed",
  hzd: "Horizon Zero Dawn",
  botw: "Breath of the Wild",
  dmc: "Devil May Cry",
  nfs: "Need for Speed",
  bf: "Battlefield",
  ds: "Dark Souls",
};
const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI"];

/** Deterministic "Did you mean": abbreviations, digits ↔ Roman numerals, noise words dropped. */
export function fallbackSuggestions(q) {
  const query = str(q, 120);
  const tokens = query.split(/\s+/).filter(Boolean);
  const out = new Set();
  const expanded = tokens.map((t) => ABBREVIATIONS[t.toLowerCase()] || t);
  const swapNumerals = (list) =>
    list.map((t) => {
      if (/^\d{1,2}$/.test(t) && ROMAN[Number(t)]) return ROMAN[Number(t)];
      const i = ROMAN.indexOf(t.toUpperCase());
      return i > 0 && t.length > 0 && /^[ivx]+$/i.test(t) ? String(i) : t;
    });
  out.add(expanded.join(" "));
  out.add(swapNumerals(expanded).join(" "));
  out.add(tokens.filter((t) => !/^(the|edition|remastered|remake|deluxe|goty|ps[45]|playstation)$/i.test(t)).join(" "));
  if (tokens.length > 2) out.add(tokens.slice(0, -1).join(" "));
  return [...out].map((s) => s.trim()).filter((s) => s && s.toLowerCase() !== query.toLowerCase()).slice(0, 3);
}

/** When RAWG finds nothing, up to three corrected titles. */
export async function suggestTitles(q, ask) {
  const out = await tryAsk(
    ask,
    `A user searched a PS5/PS4 game database for "${str(q, 120)}" and found nothing. It may be misspelled, abbreviated or use the wrong numeral.
Suggest up to 3 real PlayStation game titles they most likely meant. Titles only.
Return ONLY JSON: {"suggestions":["...","..."]}`,
    { temperature: 0.2 }
  );
  const list = (Array.isArray(out?.suggestions) ? out.suggestions : [])
    .map((s) => str(s, 80))
    .filter((s) => s && s.toLowerCase() !== str(q, 120).toLowerCase() && words(s) <= 10);
  if (list.length) return { suggestions: [...new Set(list)].slice(0, 3), source: "ollama" };
  return { suggestions: fallbackSuggestions(q), source: "fallback" };
}
