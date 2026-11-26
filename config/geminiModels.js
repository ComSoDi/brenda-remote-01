// config/geminiModels.js
// The ONE place that names Gemini models and the settings that differ per
// model (PRD "Brenda Gemini Model Migration", Spec 0, 2026-11).
//
// Switching a model = changing an env var on Render (Save and deploy, no code
// change). Each model has a PROFILE holding its own settings, so switching
// back also restores the old settings — that's the rollback switch:
//   GEMINI_LIVE_MODEL=gemini-3.8-live        rollback: gemini-3.1-flash-live-preview
//   GEMINI_CHAT_MODEL=gemini-3.5-flash-lite  rollback: gemini-2.5-flash
//     (note: from 2026-12-01 Google routes gemini-2.5-flash to 3.5 Flash-Lite
//      anyway, so the TEXT rollback stops meaning anything after that date)
// Unset → the new default. Unknown ID → an error in the log + the new default.
//
// Old profiles must reproduce the pre-migration request payloads exactly —
// see test/geminiModels.test.js.

export const LIVE_DEFAULT = "gemini-3.8-live";
export const TEXT_DEFAULT = "gemini-3.5-flash-lite";

// ── Live (TALK) ─────────────────────────────────────────────────────────────
// gemini3:        3.x Live protocol — client_content mid-session and
//                 media_chunks must be rewritten (server.js processClientMessage).
// thinkingConfig: added to the setup's generation_config; null = send none
//                 (3.8 Live has no thinking setting).
// toolBehavior:   set on every function declaration in the setup. 3.8 Live
//                 defaults to NON_BLOCKING (Brenda keeps talking before a
//                 tool answers); BLOCKING keeps 3.1's wait-for-the-result.
const LIVE_PROFILES = {
  "gemini-3.8-live": {
    gemini3: true,
    thinkingConfig: null,
    toolBehavior: "BLOCKING",
  },
  "gemini-3.1-flash-live-preview": {
    gemini3: true,
    thinkingConfig: { thinking_level: "minimal" },
    toolBehavior: null,
  },
  "gemini-2.5-flash-native-audio-preview-12-2025": {
    gemini3: false,
    thinkingConfig: null,
    toolBehavior: null,
  },
};

// ── Text (TEXT chat, news, recap, RDS, correction…) ─────────────────────────
// sampling: temperature is honoured. Gemini 3+ ignores temperature/topP/topK
//           (future models answer HTTP 400), so 3.5 sends none.
// thinking: "budget" = thinkingBudget (2.5); "level" = thinkingLevel (3.x —
//           thinking can't be fully off, "minimal" is the closest).
const TEXT_PROFILES = {
  "gemini-3.5-flash-lite": { sampling: false, thinking: "level" },
  "gemini-2.5-flash":      { sampling: true,  thinking: "budget" },
};

const THINKING_LEVELS = new Set(["minimal", "low", "medium", "high"]);

const warned = new Set();
function warnOnce(key, msg) {
  if (warned.has(key)) return;
  warned.add(key);
  console.error(msg);
}

function resolveId(envValue, profiles, fallback, kind) {
  const raw = String(envValue ?? "").trim().replace(/^models\//, "");
  if (!raw) return fallback;
  if (profiles[raw]) return raw;
  warnOnce(`${kind}:${raw}`, `[geminiModels] Unknown ${kind} model "${raw}" — using ${fallback} instead. Known: ${Object.keys(profiles).join(", ")}`);
  return fallback;
}

/** Active Live (TALK) profile, from GEMINI_LIVE_MODEL. */
export function getLiveProfile(envValue = process.env.GEMINI_LIVE_MODEL) {
  const id = resolveId(envValue, LIVE_PROFILES, LIVE_DEFAULT, "Live");
  return { id, modelPath: `models/${id}`, ...LIVE_PROFILES[id] };
}

/** Active text profile, from GEMINI_CHAT_MODEL (or an override such as RDS_CONSOLIDATE_MODEL). */
export function getTextProfile(envValue = process.env.GEMINI_CHAT_MODEL) {
  const id = resolveId(envValue, TEXT_PROFILES, TEXT_DEFAULT, "text");
  return { id, ...TEXT_PROFILES[id] };
}

/**
 * The setup's function declarations for this Live profile. Never mutates the
 * shared tool objects (TEXT chat sends the same ones without `behavior`).
 */
export function liveFunctionDeclarations(profile, declarations) {
  if (!profile.toolBehavior) return declarations;
  return declarations.map((d) => ({ ...d, behavior: profile.toolBehavior }));
}

// TEXT chat thinking, read per request so Render changes apply at once.
//   2.5: CHAT_THINKING_BUDGET (0 = off, default; -1 = Gemini decides;
//        N = at most N tokens) and CHAT_THINKING_BUDGET_GAME while a game runs.
//   3.x: CHAT_THINKING_LEVEL (minimal = default; low / medium / high) and
//        CHAT_THINKING_LEVEL_GAME while a game runs (defaults to the above).
function chatThinkingBudget(game) {
  const read = (v) => (v === undefined || String(v).trim() === "" ? null : Number(v));
  const base = read(process.env.CHAT_THINKING_BUDGET);
  const budget = game ? (read(process.env.CHAT_THINKING_BUDGET_GAME) ?? base) : base;
  return Number.isFinite(budget) ? budget : 0;
}

function chatThinkingLevel(game) {
  const read = (name) => {
    const v = String(process.env[name] ?? "").trim().toLowerCase();
    if (!v) return null;
    if (THINKING_LEVELS.has(v)) return v;
    warnOnce(`level:${name}:${v}`, `[geminiModels] ${name}="${v}" is not one of ${[...THINKING_LEVELS].join("/")} — ignored`);
    return null;
  };
  const base = read("CHAT_THINKING_LEVEL");
  return (game ? (read("CHAT_THINKING_LEVEL_GAME") ?? base) : base) ?? "minimal";
}

/**
 * generationConfig for a text call, built for the active model.
 *   temperature — kept only where the model honours it (2.5).
 *   thinking    — undefined: send no thinking setting (model default);
 *                 "off":   2.5 thinkingBudget 0 / 3.x thinkingLevel "minimal";
 *                 "chat":  the TEXT chat env settings above (`game` picks the game ones).
 *   ...rest     — passed through unchanged (maxOutputTokens, responseMimeType…).
 */
export function textGenerationConfig(profile, { temperature, thinking, game = false, ...rest } = {}) {
  const cfg = {};
  if (profile.sampling && temperature !== undefined) cfg.temperature = temperature;
  Object.assign(cfg, rest);
  if (thinking === "off" || thinking === "chat") {
    cfg.thinkingConfig = profile.thinking === "budget"
      ? { thinkingBudget: thinking === "off" ? 0 : chatThinkingBudget(game) }
      : { thinkingLevel: thinking === "off" ? "minimal" : chatThinkingLevel(game) };
  }
  return cfg;
}
