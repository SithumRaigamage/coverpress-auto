/* Ollama-assisted features. Every feature runs twice: with a stubbed llama3.2
   that answers, and with Ollama unreachable (the fallback path that needs no
   model). Covers always complete either way. */

import { test, after, describe } from "node:test";
import assert from "node:assert/strict";
import { boot, png, getJson, post, put } from "./helpers.mjs";
import {
  artIdeas, backCopy, explainQc, fallbackSuggestions, moodColour, reconcileColour, shelfDescription, suggestTitles,
} from "../lib/assist.mjs";
import { contrastRatio } from "../lib/color.mjs";

const DEAD = "http://127.0.0.1:9";
const LIVE = "http://ollama.test:11434";
const realFetch = globalThis.fetch;
const ollamaCalls = [];

/** The stubbed llama3.2: answers by recognising which feature's prompt it got. */
function reply(prompt) {
  if (/description for a shelf/.test(prompt)) return { description: "A rainy-weekend shelf of slow, beautiful adventures and one loud racer." };
  if (/back-cover text/.test(prompt)) {
    return {
      tagline: "Carry the lantern home",
      blurb: "You walk a long road through a quiet kingdom with a lantern and a map. ".repeat(5).trim(),
      features: ["Hand-drawn kingdom", "Lantern puzzles", "Quiet, slow travel", "Three endings"],
    };
  }
  if (/visual mood/.test(prompt)) return { mood: "neon", colour: "#FF2BD6" };
  if (/failed some checks/.test(prompt)) return { sentence: "The title sits on a busy sky; move it to the bottom where the art is calmer.", fix: { titleAnchor: "bottom", panelW: 1 } };
  if (/three DIFFERENT image-generation prompts/.test(prompt)) {
    return { ideas: ["A lone lantern bearer on a cliff road at dusk, warm light against blue mist, painterly.", "A vast valley of ruined towers seen from above, tiny traveller, golden haze, soft painterly light.", "A single cracked brass lantern on dark velvet, rim lit, deep amber and teal palette, still life."] };
  }
  if (/found nothing/.test(prompt)) return { suggestions: ["Grand Theft Auto V", "Grand Theft Auto IV"] };
  if (/"reply":"ok"/.test(prompt)) return { reply: "ok" };
  return {};
}

globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.startsWith(LIVE)) {
    const body = JSON.parse(init.body);
    ollamaCalls.push(body);
    return new Response(JSON.stringify({ message: { content: JSON.stringify(reply(body.messages[0].content)) } }), {
      headers: { "content-type": "application/json" },
    });
  }
  if (url.startsWith("https://api.rawg.io/")) {
    const p = new URL(url);
    if (p.pathname === "/api/games") return new Response(JSON.stringify({ count: 0, next: null, results: [] }));
    if (p.pathname === "/api/games/42/screenshots") return new Response(JSON.stringify({ results: [{ id: 1, image: "https://img.test/s.jpg", width: 1280, height: 720 }] }));
    if (p.pathname === "/api/games/42") {
      return new Response(JSON.stringify({ id: 42, slug: "lantern", name: "Lantern Road", released: "2024-01-01", description_raw: "A long road through a quiet kingdom. You carry a lantern. Every village has a story.", genres: [{ name: "Adventure" }, { name: "Racing" }], tags: [], publishers: [{ name: "P" }], background_image: "https://img.test/bg.jpg", platforms: [] }));
    }
  }
  if (url.startsWith("https://img.test/")) return new Response(png(1280, 720));
  return realFetch(input, init);
};

const live = () => (process.env.OLLAMA_HOST = LIVE);
const dead = () => (process.env.OLLAMA_HOST = DEAD);
process.env.RAWG_KEY = "k";
process.env.VISION_REVIEW = "false";
const server = await boot();
live();
after(async () => {
  globalThis.fetch = realFetch;
  dead();
  delete process.env.RAWG_KEY;
  delete process.env.VISION_REVIEW;
  await server.stop();
});
const url = server.url;
const meta = { name: "Lantern Road", genres: ["Adventure", "Racing"], released: "2024-01-01", description: "A long road through a quiet kingdom. You carry a lantern. Every village has a story.", tags: [] };
const unreachable = async (prompt) => {
  const { ollamaJson } = await import("../lib/sources.mjs");
  return ollamaJson(prompt, { host: DEAD, model: "llama3.2" });
};

describe("a. shelf description", () => {
  test("Ollama answers: stored on the project and returned with it", async () => {
    live();
    const res = await (await post(url, "/api/projects/describe", { name: "Rainy weekend", games: ["Lantern Road"] })).json();
    assert.equal(res.source, "ollama");
    assert.match(res.description, /rainy-weekend/);
    const created = await (await post(url, "/api/projects", { name: "Rainy weekend", description: res.description })).json();
    assert.equal(created.project.description, res.description);
    const list = (await getJson(url, "/api/projects")).body.projects;
    assert.equal(list.find((p) => p.id === created.project.id).description, res.description);
  });
  test("Ollama down: a deterministic sentence from the name and games", async () => {
    const out = await shelfDescription({ name: "Living room", games: ["A", "B", "C", "D"] }, unreachable);
    assert.equal(out.source, "fallback");
    assert.equal(out.description, "Living room: a personal shelf with A, B and C, plus 1 more.");
  });
});

describe("b. back-cover text", () => {
  test("Ollama answers: one call gives tagline, 60–90 word blurb and 3–4 bullets", async () => {
    live();
    ollamaCalls.length = 0;
    const out = await (await post(url, "/api/games/42/copy", { refresh: true })).json();
    assert.equal(ollamaCalls.length, 1, "a single call");
    assert.equal(ollamaCalls[0].format, "json");
    assert.equal(out.source, "ollama");
    assert.equal(out.tagline, "Carry the lantern home");
    const n = out.blurb.split(/\s+/).length;
    assert.ok(n >= 60 && n <= 90, `${n} words`);
    assert.ok(out.features.length >= 3 && out.features.length <= 4);
  });
  test("Regenerate one part keeps the user's edits to the others", async () => {
    const out = await (await post(url, "/api/games/42/copy", { part: "tagline", current: { tagline: "old", blurb: "My own edited blurb stays exactly as I wrote it here.", features: ["Mine one", "Mine two", "Mine three"] } })).json();
    assert.equal(out.tagline, "Carry the lantern home");
    assert.equal(out.blurb, "My own edited blurb stays exactly as I wrote it here.");
    assert.deepEqual(out.features, ["Mine one", "Mine two", "Mine three"]);
    assert.equal(out.parts.blurb, "kept");
  });
  test("Ollama down: RAWG-derived text, every part filled", async () => {
    const out = await backCopy(meta, unreachable);
    assert.equal(out.source, "fallback");
    assert.match(out.tagline, /ADVENTURE/);
    assert.match(out.blurb, /quiet kingdom/);
    assert.ok(out.features.length >= 3);
  });
  test("a malformed answer is not trusted: bad parts fall back", async () => {
    const out = await backCopy(meta, async () => ({ tagline: "x".repeat(300), blurb: "too short", features: "not a list" }));
    assert.equal(out.source, "fallback");
    assert.equal(out.parts.tagline, "fallback");
  });
});

describe("c. mood colour", () => {
  test("Ollama answers: mood word kept, colour checked against the art and made readable", async () => {
    const out = await moodColour(meta, async () => ({ mood: "neon", colour: "#FF2BD6" }), { artColour: "#1F7A3A" });
    assert.equal(out.mood, "neon");
    assert.equal(out.source, "ollama");
    assert.equal(out.adjusted, true, "a magenta that clashes with green art is pulled towards it");
    assert.ok(contrastRatio(out.colour, "#FFFFFF") >= 4.5, `${out.colour} ${out.contrast}`);
  });
  test("Ollama down: mood from the genre table, still 4.5:1", async () => {
    const out = await moodColour({ ...meta, genres: ["Horror"] }, unreachable);
    assert.equal(out.source, "fallback");
    assert.equal(out.mood, "grim");
    assert.ok(contrastRatio(out.colour, "#FFFFFF") >= 4.5);
  });
  test("every colour the reconciler returns passes 4.5:1 with white text", () => {
    for (const c of ["#FFFFFF", "#C8F26A", "#FFFF00", "#00FFFF", "#808080", "#123456"]) {
      assert.ok(contrastRatio(reconcileColour(c, "#FF8800").colour, "#FFFFFF") >= 4.5, c);
    }
  });
  test("the route samples the picked art", async () => {
    live();
    const art = (await getJson(url, "/api/games/42/art")).body;
    const out = await (await post(url, "/api/games/42/mood", { artId: art.items[0].id })).json();
    assert.equal(out.mood, "neon");
    assert.match(out.artColour || "", /^#[0-9A-F]{6}$/);
    assert.ok(out.contrast >= 4.5);
  });
});

describe("d. QC explainer", () => {
  const issues = [{ level: "warn", code: "title_contrast", msg: "Title sits on a bright area." }];
  test("Ollama answers: one sentence and a whitelisted fix (unknown keys dropped)", async () => {
    const out = await explainQc({ issues, cfg: { titleAnchor: "top" }, title: "T" }, async () => reply("failed some checks"));
    assert.equal(out.source, "ollama");
    assert.match(out.sentence, /busy sky/);
    assert.deepEqual(out.fix, { titleAnchor: "bottom" }, "panelW is print geometry and never accepted");
  });
  test("Ollama down: the rule table suggests flipping the title", async () => {
    const out = await explainQc({ issues, cfg: { titleAnchor: "top" }, title: "T" }, unreachable);
    assert.equal(out.source, "fallback");
    assert.match(out.sentence, /Title position: bottom/);
    assert.deepEqual(out.fix, { titleAnchor: "bottom" });
  });
});

describe("e. art prompt ideas", () => {
  test("Ollama answers: three different prompts", async () => {
    live();
    const out = await (await post(url, "/api/games/42/ai-prompt-ideas", {})).json();
    assert.equal(out.source, "ollama");
    assert.equal(out.ideas.length, 3);
    assert.equal(new Set(out.ideas).size, 3);
  });
  test("Ollama down: three deterministic prompts", async () => {
    const out = await artIdeas(meta, unreachable);
    assert.equal(out.source, "fallback");
    assert.equal(out.ideas.length, 3);
    assert.match(out.ideas[1], /Lantern Road/);
  });
});

describe("f. smart search", () => {
  test("Ollama answers: Did you mean… when RAWG finds nothing", async () => {
    live();
    const body = (await getJson(url, "/api/rawg/search?q=gta%20fiev")).body;
    assert.equal(body.games.length, 0);
    assert.deepEqual(body.suggestions, ["Grand Theft Auto V", "Grand Theft Auto IV"]);
    assert.equal(body.suggestionSource, "ollama");
  });
  test("Ollama down: abbreviations and numerals are expanded", async () => {
    const out = await suggestTitles("gta 5", unreachable);
    assert.equal(out.source, "fallback");
    assert.ok(out.suggestions.includes("Grand Theft Auto V"), JSON.stringify(out.suggestions));
    assert.deepEqual(fallbackSuggestions("God of War 2"), ["God of War II", "God of War"]);
  });
});

describe("switches, Test Ollama and the build", () => {
  test("a feature switched off never calls Ollama and uses its fallback", async () => {
    live();
    const list = (await getJson(url, "/api/settings/ollama")).body;
    assert.ok(list.features.find((f) => f.key === "qcReview").model, "llava");
    assert.equal(list.features.find((f) => f.key === "backCopy").model, "llama3.2");
    assert.equal((await put(url, "/api/settings/ollama", { feature: "nope", enabled: false })).status, 400);
    await put(url, "/api/settings/ollama", { feature: "smartSearch", enabled: false });
    ollamaCalls.length = 0;
    const body = (await getJson(url, "/api/rawg/search?q=gta%205")).body;
    assert.equal(ollamaCalls.length, 0);
    assert.equal(body.suggestionSource, "fallback");
    await put(url, "/api/settings/ollama", { feature: "smartSearch", enabled: true });
  });

  test("Test Ollama reports the response time, and a clear error when it is down", async () => {
    live();
    const ok = await (await post(url, "/api/settings/ollama/test", {})).json();
    assert.equal(ok.ok, true);
    assert.equal(ok.reply, "ok");
    assert.equal(typeof ok.ms, "number");
    dead();
    const down = await (await post(url, "/api/settings/ollama/test", {})).json();
    assert.equal(down.ok, false);
    assert.match(down.error, /Is Ollama running/);
    live();
  });

  test("with Ollama answering, a build uses its copy and mood; with it down, the cover still completes", async () => {
    live();
    const a = await (await post(url, "/api/games/42/covers", { platform: "PS5" })).json();
    await server.app.worker.drain();
    let run = (await getJson(url, `/api/covers/${a.cover.id}/run`)).body;
    assert.equal(run.run.state, "done");
    assert.match(run.run.steps.find((s) => s.key === "copy").detail, /Saved copy|llama3\.2/);
    assert.ok(run.run.log.some((l) => /Mood neon \(llama3\.2\)/.test(l.msg)), "mood applied");
    const overrides = JSON.parse(server.app.db.prepare("SELECT overrides FROM covers WHERE id = ?").get(a.cover.id).overrides);
    assert.ok(contrastRatio(overrides.accent, "#FFFFFF") >= 4.5);
    assert.equal(overrides.spineColor, overrides.accent);
    if (run.cover.status !== "auto_approved") assert.ok(run.cover.explain?.sentence, "review covers carry an explainer");

    dead();
    await post(url, `/api/covers/${a.cover.id}/retry`, {});
    await server.app.worker.drain();
    run = (await getJson(url, `/api/covers/${a.cover.id}/run`)).body;
    assert.equal(run.run.state, "done", "no model needed");
    assert.ok(run.run.log.some((l) => /genre fallback/.test(l.msg)));
    const versions = (await getJson(url, `/api/covers/${a.cover.id}/versions`)).body.versions;
    if (versions[0].explain) assert.ok(["ollama", "fallback"].includes(versions[0].explain.source));
    live();
  });

  test("a colour picked in the live preview is locked through the build", async () => {
    live();
    const res = await (await post(url, "/api/games/42/covers", { platform: "PS4", colour: "#FFEE00", titleAnchor: "bottom" })).json();
    await server.app.worker.drain();
    const overrides = JSON.parse(server.app.db.prepare("SELECT overrides FROM covers WHERE id = ?").get(res.cover.id).overrides);
    assert.equal(overrides.titleAnchor, "bottom");
    assert.equal(overrides.accent, overrides.spineColor);
    assert.ok(contrastRatio(overrides.accent, "#FFFFFF") >= 4.5, "even a user pick is made readable");
    assert.notEqual(overrides.accent, "#FF2BD6".toUpperCase(), "the mood step did not replace it");
  });

  test("approve can be undone exactly", async () => {
    const cover = (await getJson(url, "/api/covers")).body.covers[0];
    const before = { status: cover.status, approvedRenderId: cover.approvedRenderId };
    await post(url, `/api/covers/${cover.id}/decision`, { decision: "approved" });
    const undo = await post(url, `/api/covers/${cover.id}/status`, before);
    assert.equal(undo.status, 200);
    const after = (await getJson(url, "/api/covers")).body.covers.find((c) => c.id === cover.id);
    assert.equal(after.status, before.status);
    assert.equal((await post(url, `/api/covers/${cover.id}/status`, { status: "processing" })).status, 400);
  });
});
