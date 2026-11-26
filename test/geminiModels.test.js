// test/geminiModels.test.js — run with: npm test
// Model profiles (config/geminiModels.js):
//  - the OLD profiles must build exactly the request settings Brenda sent
//    before the migration (copied from the code at tag pre-model-migration-2026-11);
//  - the NEW profiles must carry no field Gemini 3 deprecates.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  getLiveProfile, getTextProfile, liveFunctionDeclarations, textGenerationConfig,
  LIVE_DEFAULT, TEXT_DEFAULT,
} from "../config/geminiModels.js";

const ENV_KEYS = ["CHAT_THINKING_BUDGET", "CHAT_THINKING_BUDGET_GAME", "CHAT_THINKING_LEVEL", "CHAT_THINKING_LEVEL_GAME"];
beforeEach(() => { for (const k of ENV_KEYS) delete process.env[k]; });

const OLD_TEXT = getTextProfile("gemini-2.5-flash");
const NEW_TEXT = getTextProfile("gemini-3.5-flash-lite");

// Every text call site: [name, options passed today, payload sent before the migration]
const CALL_SITES = [
  ["chat (api/chat.js)", { temperature: 0.7, thinking: "chat" }, { temperature: 0.7, thinkingConfig: { thinkingBudget: 0 } }],
  ["transcript correction", { temperature: 0, thinking: "off" }, { temperature: 0, thinkingConfig: { thinkingBudget: 0 } }],
  ["topic starter", { temperature: 1, maxOutputTokens: 512, thinking: "off" }, { temperature: 1, maxOutputTokens: 512, thinkingConfig: { thinkingBudget: 0 } }],
  ["RDS extraction", { temperature: 0, maxOutputTokens: 1024, thinking: "off" }, { temperature: 0, maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } }],
  ["RDS consolidation", { temperature: 0, responseMimeType: "application/json" }, { temperature: 0, responseMimeType: "application/json" }],
  ["recap", { temperature: 0.2, responseMimeType: "application/json", thinking: "off" }, { temperature: 0.2, responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } }],
  // headlines used snake_case (thinking_budget) — same request for Gemini, now spelled like the rest (4b).
  ["headlines", { temperature: 0.2, thinking: "off" }, { temperature: 0.2, thinkingConfig: { thinkingBudget: 0 } }],
  ["news search", { temperature: 0.7 }, { temperature: 0.7 }],
  ["news greeting", { temperature: 0.9 }, { temperature: 0.9 }],
  ["gossip", { temperature: 0.9 }, { temperature: 0.9 }],
  ["web_search (TEXT)", { thinking: "off" }, { thinkingConfig: { thinkingBudget: 0 } }],
];

for (const [name, opts, before] of CALL_SITES) {
  test(`2.5 profile reproduces today's payload: ${name}`, () => {
    assert.deepEqual(textGenerationConfig(OLD_TEXT, opts), before);
  });
  test(`3.5 profile sends no deprecated field: ${name}`, () => {
    const cfg = textGenerationConfig(NEW_TEXT, opts);
    for (const k of ["temperature", "topP", "topK", "candidateCount"]) assert.equal(k in cfg, false, `${k} present`);
    assert.equal(cfg.thinkingConfig?.thinkingBudget, undefined, "thinkingBudget present");
  });
}

test("2.5 chat thinking follows CHAT_THINKING_BUDGET(_GAME) as before", () => {
  process.env.CHAT_THINKING_BUDGET = "-1";
  assert.deepEqual(textGenerationConfig(OLD_TEXT, { temperature: 0.7, thinking: "chat" }).thinkingConfig, { thinkingBudget: -1 });
  process.env.CHAT_THINKING_BUDGET_GAME = "512";
  assert.deepEqual(textGenerationConfig(OLD_TEXT, { thinking: "chat", game: true }).thinkingConfig, { thinkingBudget: 512 });
});

test("3.5 chat thinking: minimal by default, CHAT_THINKING_LEVEL(_GAME) when set, bad values ignored", () => {
  assert.deepEqual(textGenerationConfig(NEW_TEXT, { thinking: "chat" }).thinkingConfig, { thinkingLevel: "minimal" });
  process.env.CHAT_THINKING_LEVEL = "low";
  assert.deepEqual(textGenerationConfig(NEW_TEXT, { thinking: "chat" }).thinkingConfig, { thinkingLevel: "low" });
  assert.deepEqual(textGenerationConfig(NEW_TEXT, { thinking: "chat", game: true }).thinkingConfig, { thinkingLevel: "low" });
  process.env.CHAT_THINKING_LEVEL_GAME = "medium";
  assert.deepEqual(textGenerationConfig(NEW_TEXT, { thinking: "chat", game: true }).thinkingConfig, { thinkingLevel: "medium" });
  process.env.CHAT_THINKING_LEVEL = "turbo";
  assert.deepEqual(textGenerationConfig(NEW_TEXT, { thinking: "chat" }).thinkingConfig, { thinkingLevel: "minimal" });
});

test("text profile resolution: unset → new default, unknown → new default, models/ prefix ok", () => {
  assert.equal(getTextProfile("").id, TEXT_DEFAULT);
  assert.equal(getTextProfile(undefined).id, TEXT_DEFAULT);
  assert.equal(getTextProfile("gemini-9-imaginary").id, TEXT_DEFAULT);
  assert.equal(getTextProfile("models/gemini-2.5-flash").id, "gemini-2.5-flash");
});

// ── Live ────────────────────────────────────────────────────────────────────
const TOOLS = [{ name: "recall_memory", parameters: {} }, { name: "challenge", parameters: {} }];

test("3.1 Live profile = today's setup: thinking minimal, tools untouched, 3.x protocol", () => {
  const p = getLiveProfile("gemini-3.1-flash-live-preview");
  assert.equal(p.modelPath, "models/gemini-3.1-flash-live-preview");
  assert.deepEqual(p.thinkingConfig, { thinking_level: "minimal" });
  assert.equal(p.gemini3, true);
  assert.equal(liveFunctionDeclarations(p, TOOLS), TOOLS); // same objects, nothing added
});

test("3.8 Live profile: no thinking setting, every tool BLOCKING, shared tools not mutated", () => {
  const p = getLiveProfile("gemini-3.8-live");
  assert.equal(p.thinkingConfig, null);
  assert.equal(p.gemini3, true);
  const decls = liveFunctionDeclarations(p, TOOLS);
  assert.ok(decls.every((d) => d.behavior === "BLOCKING"));
  assert.ok(TOOLS.every((d) => !("behavior" in d)), "shared TEXT tool objects were changed");
});

test("Live profile resolution: unset/unknown → 3.8; 2.5 native audio keeps the old protocol", () => {
  assert.equal(getLiveProfile("").id, LIVE_DEFAULT);
  assert.equal(getLiveProfile("gemini-live-imaginary").id, LIVE_DEFAULT);
  assert.equal(getLiveProfile("gemini-2.5-flash-native-audio-preview-12-2025").gemini3, false);
});
