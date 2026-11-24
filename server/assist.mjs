/* Ollama feature switches and the `ask` function the assisted features use.

   Each feature (lib/assist.mjs, plus llava's QC review in the build) has an
   on/off switch stored per account in the settings table (default on). When a
   feature is off — or Ollama is unreachable — its deterministic fallback runs,
   so nothing in the product depends on a model being present. */

import { ollamaJson } from "../lib/sources.mjs";
import { llmConfig, llmOpts } from "./llm.mjs";
import * as repo from "./repo.mjs";

export const FEATURES = [
  { key: "shelfDescription", label: "Shelf descriptions", model: "text", detail: "“Write with AI” drafts 1–2 sentences from a shelf’s name and games." },
  { key: "backCopy", label: "Back-cover text", model: "text", detail: "Tagline, 60–90 word blurb and 3–4 bullets from RAWG data; each part can be regenerated." },
  { key: "moodColour", label: "Mood colour", model: "text", detail: "Picks the band/spine colour and a mood word, checked against the art and for 4.5:1 text contrast." },
  { key: "qcReview", label: "QC review", model: "vision", detail: "Looks at each rendered front for clipped or unreadable titles and bad crops." },
  { key: "qcExplainer", label: "QC explainer", model: "text", detail: "Turns QC issues into one plain sentence with a one-click fix." },
  { key: "artIdeas", label: "Art prompt ideas", model: "text", detail: "“3 ideas” drafts three different AI-art prompts." },
  { key: "smartSearch", label: "Smart search", model: "text", detail: "“Did you mean…” when RAWG finds nothing." },
];
const KEYS = new Set(FEATURES.map((f) => f.key));
const settingKey = (feature) => `ollama${feature[0].toUpperCase()}${feature.slice(1)}`;

export function createAssist({ db, accountId }) {
  const enabled = (feature) => repo.getSettings(db, accountId())[settingKey(feature)] !== "false";

  function setEnabled(feature, on) {
    if (!KEYS.has(feature)) return false;
    repo.setSettings(db, accountId(), { [settingKey(feature)]: on ? "true" : "false" });
    return true;
  }

  /** The `ask` for a feature, or null when it is switched off (fallback only). */
  function askFor(feature) {
    if (!enabled(feature)) return null;
    const def = FEATURES.find((f) => f.key === feature);
    const config = llmConfig();
    return (prompt, extra = {}) => ollamaJson(prompt, llmOpts(config, def?.model === "vision" ? "vision" : "text", extra));
  }

  function list() {
    const config = llmConfig();
    return FEATURES.map((f) => ({
      ...f,
      model: f.model === "vision" ? config.ollama.visionModel : config.ollama.textModel,
      enabled: enabled(f.key) && (f.key !== "qcReview" || config.vision),
      lockedOff: f.key === "qcReview" && !config.vision ? "VISION_REVIEW=false in .env" : null,
    }));
  }

  /** "Test Ollama": a tiny JSON prompt, timed. */
  async function test() {
    const config = llmConfig();
    const started = Date.now();
    const out = await ollamaJson('Reply with ONLY this JSON: {"reply":"ok"}', llmOpts(config, "text", { temperature: 0, timeoutMs: 20_000 }));
    const ms = Date.now() - started;
    if (out && typeof out === "object") {
      return { ok: true, ms, model: config.ollama.textModel, host: config.ollama.host, reply: String(out.reply ?? JSON.stringify(out)).slice(0, 80) };
    }
    return { ok: false, ms, model: config.ollama.textModel, host: config.ollama.host, error: `No JSON answer from ${config.ollama.host} (${config.ollama.textModel}). Is Ollama running, with the model pulled?` };
  }

  return { enabled, setEnabled, askFor, list, test };
}
