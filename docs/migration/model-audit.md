# Gemini model migration — audit and Phase 0–2 report (local only)

2026-11-14 · branch `feat/gemini-model-migration` (local, nothing committed or pushed — no push before 2026-11-26).
Rollback tag `pre-model-migration-2026-11` (local) = `d0b4aa0`.

## What is done

| Step | Result |
|---|---|
| Phase 0 snapshot | Tag + branch created locally. Local `.env` backed up to `D:\00_AI\Brenda\env-backup-local-2026-11-14.env`; Render env backup done by Mike. No `@google/genai` package (plain REST + WebSocket); `package-lock.json` stays gitignored. |
| Spec 0 model profiles | `config/geminiModels.js` — the only place naming models. `GEMINI_LIVE_MODEL` / `GEMINI_CHAT_MODEL` pick a profile; each profile carries its own settings. Unset/unknown → new default (unknown also logs an error). Startup log prints both active models. |
| Phase 0 gate | Server starts unchanged on the old profiles (3.1 Live + 2.5 Flash). Snapshot tests prove the old profiles build the exact pre-migration settings for all 11 text call sites. |
| Spec A (Live 3.8) | No thinking setting on 3.8; every function declaration `behavior: "BLOCKING"` (shared TEXT tool objects untouched); 3.x message rewrite (client_content → realtime_input.text) kept for 3.8. |
| Spec B (text 3.5) | No temperature on 3.5 (kept in the 2.5 profile); thinkingBudget → thinkingLevel (`minimal` for "off" calls; TEXT chat reads `CHAT_THINKING_LEVEL` / `_GAME`, default minimal); answer text joins all non-thought parts; price row added. |
| Tests | `npm test` — 28/28 pass. `npm run smoke:models` — ALL OK (see below). |
| Local switch | Local `.env` now: `GEMINI_LIVE_MODEL=gemini-3.8-live`, `GEMINI_CHAT_MODEL=gemini-3.5-flash-lite` (old values kept as `# rollback:` comments). |

### Smoke test (2026-11-14, real API, no DB)

| Model | Result | Time | Brenda said |
|---|---|---|---|
| gemini-2.5-flash | OK (text + JSON) | 745 ms | "Ay, mi vida, ¿la rodilla? Eso es lo peor. Ponte un poco de Reflex…" |
| gemini-3.5-flash-lite | OK (text + JSON), 0 thinking tokens | 1,091 ms | "Ay, hijo mío, ponte una mantita caliente y descansa un ratito…" |
| gemini-3.1-flash-live-preview | OK: tool call answered, audio, transcript | first audio 1,126 ms | "¡Hola, majo! Pues mira, sé jugar a las Veinte preguntas…" |
| gemini-3.8-live | OK: BLOCKING tool call answered, audio, transcript | first audio 1,420 ms | "¡Hola, cielo! Pues podemos jugar a las veinte preguntas…" |

One run each — timings are indicative only; New Relic decides latency.

## Audit — every model touch point

| File | What was there | Change | Risk |
|---|---|---|---|
| server.js (Live setup) | `GEMINI_LIVE_MODEL` default 2.5 native audio; `IS_GEMINI_31 = startsWith("gemini-3")` sent 3.1's thinking to any 3.x | Live profile: model, thinking, tool behavior, 3.x protocol | Medium — real TALK test needed |
| server.js (RDS extract in TALK, daily consolidation) | `GEMINI_CHAT_MODEL \|\| "gemini-2.5-flash"` | text profile | Low |
| api/chat.js | temperature 0.7 + thinkingBudget from `CHAT_THINKING_BUDGET(_GAME)`; first text part only | profile config; `CHAT_THINKING_LEVEL(_GAME)` on 3.x; join text parts | Medium — main TEXT path |
| api/chat.js tool loop | Model turn re-sent as received | unchanged — already keeps Gemini 3 thought signatures | Low |
| api/transcript/correct.js | temperature 0, budget 0 | profile ("off") | Medium — golden set |
| lib/rdsService.js (fact extraction) | temperature 0, budget 0 | profile ("off") | Medium — golden set |
| lib/rdsConsolidate.js, scripts/consolidate-rds.js | temperature 0, JSON | profile | Low (manual/daily job, off locally) |
| lib/conversationRecap.js | temperature 0.2, JSON, budget 0 | profile ("off") | Low |
| api/rds/topic-starter.js | temperature 1, budget 0 | profile ("off") | Low |
| api/brenda/headlines.js | temperature 0.2, snake_case `thinking_budget` 0 | profile ("off"), camelCase (item 4b) | Low |
| api/brenda/search.js, greet.js, lib/brendaGossip.js | temperature 0.7 / 0.9, no thinking setting | profile; on 3.5 thinking stays at the model default (minimal) — 2.5 thought by default, so these may get faster | Low |
| lib/webSearch.js | budget 0 | profile ("off") | Low |
| api/voice/latency.js | `model: GEMINI_LIVE_MODEL \|\| null` | actual profile id | Low |
| lib/usage.js | no rows for the new models | rows for 3.5 Flash-Lite and 3.8 Live; search fee already per query for 3.x | Low |
| Not changed | `voice-proxy/` (not deployed, decision 5A); `public/config.js` model line (dead for the Gemini proxy path); comments naming 3.1 in canonMemory/app.js/latency.js | — | — |

Checked, nothing to do: no Vertex AI settings; no prefilled model turns; no `candidateCount`, `topP`, `topK`; no `enable_affective_dialog` / `proactivity`; no video; no session resumption (TALK uses context compression).

## Open items

1. **Mike's real tests (local, `npm run dev` restarted so it reads the new `.env`)** — the personality checklist (`docs/migration/personality-checklist.md`), in all four languages.
2. **Golden set** — not built yet: needs the sample accounts from Mike; samples shown to him before any run. Must run before 2026-12-01 (2.5 Flash answers as itself until then).
3. **B6 correction wording** — the correction prompt is unchanged; tighten it only if the golden set shows drift. Mike approves the wording.
4. **Price check** — `lib/usage.js` lists 3.1 Live text output at $0.30/1M, Google's page says $4.50/1M (same as 3.8). Left as is (affects past rows' meaning); confirm and decide.
5. **TEXT parallel tool calls** — if 3.5 ever asks for two tools at once, the loop answers only the first. Not seen in testing; watch the logs.
6. **Before deploying (after 2026-11-25)** — Render must have `GEMINI_LIVE_MODEL` / `GEMINI_CHAT_MODEL` set to the models wanted; if unset, the new code picks the NEW models.
