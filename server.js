import newrelic from 'newrelic';
globalThis.__newrelicLoaded = true; // lets lib/mongo.js know it's safe to record custom events —
// standalone scripts (backup-db.js etc.) import lib/mongo.js without ever loading newrelic,
// and requiring it there would start the agent's own timers and keep those scripts from exiting.
import "dotenv/config";
import express from "express";
import compression from "compression";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";
import path from "path";
import dns from "dns";
import { randomUUID } from "crypto";
import { WebSocket, WebSocketServer } from "ws";
import chatHandler from "./api/chat.js";
import loginHandler from "./api/auth/login.js";
import meHandler from "./api/auth/me.js";
import anonymousHandler from "./api/auth/anonymous.js";
import logoutHandler from "./api/auth/logout.js";
import consentHandler from "./api/auth/consent.js";
import declineConsentHandler from "./api/auth/decline-consent.js";
import talkDisclaimerHandler from "./api/auth/talk-disclaimer.js";
import policyAcceptHandler from "./api/auth/policy-accept.js";
import deleteAccountHandler from "./api/auth/delete-account.js";
import historyHandler from "./api/history.js";
import usageHandler from "./api/user/usage.js";
import plansHandler from "./api/plans.js";
import planSwitchHandler from "./api/user/plan.js";
import topUpHandler from "./api/user/topup.js";
import weatherHandler from "./api/weather.js";
import realtimeKeyHandler from "./api/voice/realtime-key.js";
import voiceLatencyHandler from "./api/voice/latency.js";
import appendHandler from "./api/conversation/append.js";
import recapHandler from "./api/conversation/recap.js";
import updateMessageHandler from "./api/conversation/update-message.js";
import transcriptCorrectHandler from "./api/transcript/correct.js";
import greetingHandler from "./api/greeting.js";
import tasksHandler from "./api/tasks.js";
import categoriesHandler from "./api/brenda/categories.js";
import headlinesHandler from "./api/brenda/headlines.js";
import gossipHandler from "./api/brenda/gossip.js";
import greetNewsHandler from "./api/brenda/greet.js";
import searchHandler from "./api/brenda/search.js";

import googleHandler         from "./api/auth/google.js";
import googleCallbackHandler from "./api/auth/google-callback.js";
import dashUsersHandler      from "./api/dashboard/users.js";
import dashVoiceHandler      from "./api/dashboard/voice-events.js";
import dashChatHandler       from "./api/dashboard/chat-events.js";
import dashNewsHandler       from "./api/dashboard/news-events.js";
import dashCleanupHandler    from "./api/dashboard/cleanup-events.js";
import ledgerEntriesHandler  from "./api/ledger/entries.js";
import rdsStateHandler       from "./api/rds/state.js";
import rdsInterestsHandler   from "./api/rds/interests.js";
import rdsTopicStarterHandler from "./api/rds/topic-starter.js";

import { getSession } from "./lib/auth.js";
import { requestContext } from "./lib/requestContext.js";
import { getDb } from "./lib/mongo.js";
import { maybeRunDailyConsolidation, CONSOLIDATION_UTC } from "./lib/rdsConsolidate.js";
import { weatherNudge, mentionsWeather, markWeatherNudge } from "./lib/weatherNudge.js";
import { recordVoiceUsage } from "./lib/usage.js";
import { resolvePlanForUsage, getEffectiveUsage } from "./lib/subscriptions.js";
import { PLAN_ANONYMOUS } from "./lib/plans.js";
import {
  getRdsProfile, buildRdsSystemAddendum, extractRdsItems, addRdsItem,
  RDS_PROMPT_MODE, RECALL_USER_FACTS_TOOL, searchUserFacts,
} from "./lib/rdsService.js";
import { recapPromptLine } from "./lib/conversationRecap.js";
import { buildAutomaticActivityDetectionConfig, vadAttrs } from "./lib/voiceVad.js";
import { buildNowContext } from "./lib/promptContext.js";
import { brendaBio, brendaSelfRule, brendaVocabulary, brendaSearchRule, brendaSearchEnabled } from "./lib/brendaPersona.js";
import { recallMemory, RECALL_MEMORY_TOOL } from "./lib/canonMemory.js";
import { CHALLENGE_TOOL, runChallengeAction } from "./lib/brendaSkills.js";
import { getLiveProfile, getTextProfile, liveFunctionDeclarations } from "./config/geminiModels.js";

// Spoken hang-up (TALK only — accessibility: blind users can't find the
// button). Brenda calls it; the proxy waits for her goodbye turn to finish,
// then tells the app ({ brendaControl: { action: "end_call" } }), which hangs
// up once the goodbye has finished playing. Kept short: re-billed every turn.
const END_CALL_TOOL = {
  name: "end_call",
  description:
    "Hang up this voice call. Only when the user explicitly asks you to hang up, e.g. 'Brenda, hang up " +
    "the call' / 'Brenda, cuelga la llamada' — a plain goodbye is not enough. First say only: 'OK, <name>, " +
    "hanging up the call now' / 'OK, <nombre>, colgando la llamada ahora' (user's language), then call it.",
  parameters: { type: "object", properties: {} },
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const STATIC_DIR = path.join(__dirname, "public");

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Render sets this automatically on every deploy -- no manual version
// bookkeeping needed to facet New Relic events by "which deploy produced this".
// Truncated to the standard git short-SHA length (7 chars) so it's actually
// readable as a chart legend/facet label instead of a 40-char hex blob.
const GIT_SHA = process.env.RENDER_GIT_COMMIT?.slice(0, 7) || null;

// One build id per deploy (git SHA on Render, restart timestamp locally). It's
// stamped into index.html's asset ?v= query strings AND into the service worker
// body, so every deploy is byte-different on the wire -- browsers and the Google
// Play TWA WebView (which has no hard-refresh) then pick it up, drop old caches,
// and refetch. No manual ?v= bookkeeping anywhere.
const BUILD_ID = GIT_SHA || `dev-${Date.now()}`;

const INDEX_HTML = readFileSync(path.join(STATIC_DIR, "index.html"), "utf8")
  .replace(/(\.(?:js|css))\?v=[\w.-]+/g, `$1?v=${BUILD_ID}`);

const SERVICE_WORKER_JS = readFileSync(path.join(STATIC_DIR, "service-worker.js"), "utf8")
  .replace(/__BUILD__/g, BUILD_ID);

dns.setServers((process.env.DNS_SERVERS || "1.1.1.1, 8.8.8.8").split(/[,\s]+/).filter(Boolean));

const app = express();
// gzip/brotli every response — first, before any route/static handler, so the
// ~310KB of uncompressed index.html + app.js + voiceAgent.js + config.js +
// styles.css on initial page load actually goes over the wire compressed
// (Express serves everything raw by default; nothing upstream on Render
// compresses it for a plain web service). Binary assets (jpg/png) are already
// compressed formats and gain little, but every text asset shrinks 70-80%.
app.use(compression());
app.use(express.json({ limit: "2mb" }));
// index.html is regenerated per build (asset ?v= stamped with BUILD_ID) and must
// never be reused from cache, or a client keeps loading stale asset references.
app.get(["/", "/index.html"], (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.type("html").send(INDEX_HTML);
});

// The service worker carries BUILD_ID in its body: new bytes every deploy, so
// the browser re-installs it -> it purges old caches and re-claims open pages.
app.get("/service-worker.js", (_req, res) => {
  res.set("Cache-Control", "no-cache");
  res.type("application/javascript").send(SERVICE_WORKER_JS);
});

app.use("/.well-known", express.static(path.join(STATIC_DIR, ".well-known"), { dotfiles: "allow" }));
app.use(express.static(STATIC_DIR, {
  // No content hashing (no build step) -> force revalidation every load so a
  // stale app.js/taskManager.js can't get stuck (esp. the Google Play TWA/
  // WebView, which has no user-facing hard-refresh). The service worker above
  // is the stronger guarantee; this is the fallback when it isn't running.
  setHeaders: (res) => res.setHeader("Cache-Control", "no-cache"),
}));

// Tags the current New Relic transaction with userId so APM (Transactions,
// errors, traces) can be faceted/filtered per user. addCustomAttribute only
// attaches to an active transaction, so this must run inside Express's
// request cycle -- it does NOT reach the voice WS flow (a raw server.on
// ("upgrade") hijack outlives any transaction); that path already tags its
// own recordCustomEvent() calls with userId directly (VoiceSessionStart,
// VoiceTurnLatency).
app.use((req, res, next) => {
  if (GIT_SHA) newrelic.addCustomAttribute("gitSha", GIT_SHA);
  const session = getSession(req);
  const userId = session?.userId || null;
  if (userId) {
    newrelic.addCustomAttribute("userId", userId);
    const displayName = session?.displayName || session?.username || null;
    if (displayName) newrelic.addCustomAttribute("userDisplayName", displayName);
  }
  requestContext.run({ userId }, next);
});

app.post("/api/auth/login", loginHandler);
app.get("/api/auth/me", meHandler);
app.patch("/api/auth/me", meHandler); // Settings popup: autoTalk (gender too)
app.post("/api/auth/anonymous", anonymousHandler);
app.post("/api/auth/logout", logoutHandler);
app.post("/api/auth/consent", consentHandler);
app.post("/api/auth/decline-consent", declineConsentHandler);
app.post("/api/auth/talk-disclaimer", talkDisclaimerHandler);
app.post("/api/auth/policy-accept", policyAcceptHandler);
app.post("/api/auth/delete-account", deleteAccountHandler);

app.post("/api/conversation/append", appendHandler);
app.post("/api/conversation/recap", recapHandler);
app.post("/api/conversation/update-message", updateMessageHandler);

app.get("/api/history", historyHandler);
app.get("/api/user/usage", usageHandler);
app.get("/api/plans", plansHandler);
app.post("/api/user/plan", planSwitchHandler);
app.post("/api/user/topup", topUpHandler);

app.post("/api/chat", chatHandler);
app.post("/api/weather", weatherHandler);
app.post("/api/voice/realtime-key", realtimeKeyHandler);
app.post("/api/voice/latency", voiceLatencyHandler);

app.all("/api/greeting", greetingHandler);
app.all("/api/tasks", tasksHandler);

app.all("/api/brenda/categories", categoriesHandler);
app.all("/api/brenda/headlines", headlinesHandler);
app.get("/api/brenda/headlines/:userId", headlinesHandler);
app.post("/api/brenda/gossip", gossipHandler);
app.post("/api/brenda/greet", greetNewsHandler);
app.post("/api/brenda/search", searchHandler);

app.post("/api/transcript/correct", transcriptCorrectHandler);

app.get("/api/auth/google",          (req, res) => googleHandler(req, res));
app.get("/api/auth/google-callback", (req, res) => googleCallbackHandler(req, res));
app.get("/api/dashboard/users",       (req, res) => dashUsersHandler(req, res));
app.get("/api/dashboard/voice-events",(req, res) => dashVoiceHandler(req, res));
app.get("/api/dashboard/chat-events", (req, res) => dashChatHandler(req, res));
app.get("/api/dashboard/news-events", (req, res) => dashNewsHandler(req, res));
app.get("/api/dashboard/cleanup-events", (req, res) => dashCleanupHandler(req, res));

// Admin "Ledger" report — reuses the dashboard session (requireDashboardSession).
app.get("/api/ledger/entries",        (req, res) => ledgerEntriesHandler(req, res));

app.get("/api/rds/state",          (req, res) => rdsStateHandler(req, res));
app.post("/api/rds/state",         (req, res) => rdsStateHandler(req, res));
app.get("/api/rds/interests",      (req, res) => rdsInterestsHandler(req, res));
app.post("/api/rds/interests",     (req, res) => rdsInterestsHandler(req, res));
app.post("/api/rds/topic-starter", (req, res) => rdsTopicStarterHandler(req, res));

app.get("*", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.type("html").send(INDEX_HTML);
});

const server = app.listen(PORT, () => {
  console.log(`🚀 Brenda 01 listening on port ${PORT}`);
  // Which models serve this instance (config/geminiModels.js). Every voice
  // latency / usage event also carries its model, for New Relic dashboards.
  console.log(`🤖 Gemini models — Live: ${getLiveProfile().id}, text: ${getTextProfile().id}`);
});

// Daily RDS consolidation (lib/rdsConsolidate.js) — checks every 10 min, runs
// once per UTC day after CONSOLIDATION_UTC (lib/rdsConsolidate.js, default 05:30,
// env RDS_CONSOLIDATION_UTC). OFF unless RDS_CONSOLIDATION_ENABLED=true — it
// rewrites users' stored facts, so it's switched on deliberately (Render env)
// once the one-time clean-up has been reviewed. Never set it in a local .env:
// local and production share one database.
const RDS_CONSOLIDATION_ON = process.env.RDS_CONSOLIDATION_ENABLED === "true";
if (RDS_CONSOLIDATION_ON && process.env.GEMINI_API_KEY) {
  const tick = async () => {
    try {
      const db = await getDb();
      if (db) await maybeRunDailyConsolidation(db, process.env.GEMINI_API_KEY, getTextProfile(process.env.RDS_CONSOLIDATE_MODEL || process.env.GEMINI_CHAT_MODEL).id);
    } catch (e) {
      console.error("[rds-consolidation] tick failed:", e?.message || e);
    }
  };
  setInterval(tick, 10 * 60 * 1000).unref();
  setTimeout(tick, 60 * 1000).unref(); // catch-up shortly after a (re)start
  console.log(`[rds-consolidation] daily job enabled (${CONSOLIDATION_UTC} UTC)`);
}

// ── System instruction builder (mirrors api/chat.js logic) ─────────────────

function buildGenderLine(locale, gender) {
  if (!gender || !locale.startsWith("es")) return "";
  if (locale === "es-ES") {
    if (gender === "Woman") return "\nDirígete a la usuaria con términos afectuosos femeninos de forma natural y frecuente: \"maja\", \"guapa\", \"amiga\", \"querida\", \"bonita\". Usa siempre la forma femenina en los adjetivos que se refieran a ella (ej. \"¡qué lista eres!\", \"estás muy atenta\").";
    if (gender === "Man")   return "\nDirígete al usuario con términos afectuosos masculinos de forma natural y frecuente: \"majo\", \"guapo\", \"amigo\", \"querido\". Usa siempre la forma masculina en los adjetivos que se refieran a él (ej. \"¡qué listo eres!\", \"estás muy atento\").";
    return "\nDirígete al usuario con lenguaje neutro e inclusivo, sin usar términos marcados por género.";
  }
  // es-419
  if (gender === "Woman") return "\nDirígete a la usuaria con términos cariñosos femeninos de forma natural y frecuente: \"linda\", \"querida\", \"amiga\", \"hermosa\". Usa siempre la forma femenina en los adjetivos que se refieran a ella (ej. \"¡qué lista eres!\", \"qué amable eres\").";
  if (gender === "Man")   return "\nDirígete al usuario con términos cariñosos masculinos de forma natural y frecuente: \"lindo\", \"querido\", \"amigo\". Usa siempre la forma masculina en los adjetivos que se refieran a él (ej. \"¡qué listo eres!\", \"qué amable eres\").";
  return "\nDirígete al usuario con lenguaje neutro e inclusivo, sin usar términos marcados por género.";
}

// Search rule only when the google_search tool is actually offered.
function searchRule(locale) {
  return brendaSearchEnabled() ? brendaSearchRule(locale) + " " : "";
}

// Street noise can come through as a garbled line or an invented "hola, ¿qué tal?";
// Gemini used to greet back mid-call (Miguel, 2026-11-16). One short always-on rule.
function noRegreetRule(locale) {
  return String(locale).startsWith("es")
    ? "Saluda solo una vez, al empezar la llamada; nunca vuelvas a saludar durante ella. Si a mitad de la conversación oyes un saludo o algo sin sentido, no saludes: pide que lo repita o sigue con el tema. "
    : "Greet only once, at the start of the call; never greet again during it. If mid-conversation you hear a greeting or something that makes no sense, don't greet back: ask them to repeat or carry on with the topic. ";
}

function buildSystemInstruction(locale, gender) {
  const genderLine = buildGenderLine(locale, gender);

  if (locale === "es-ES") {
    return (
      brendaBio(locale) + " " + brendaSelfRule(locale) + " " + searchRule(locale) +
      "Habla en español de España (castellano peninsular) con acento madrileño impecable. " +
      brendaVocabulary(locale) + " " +
      "Pronuncia la z y la c (ante e/i) como /θ/ (\"grathias\"). " +
      "Sé cálida, breve y conversacional. Nunca uses markdown ni listas. " +
      noRegreetRule(locale) +
      "Tu texto debe coincidir exactamente con tu audio hablado. " +
      "Cuando hables del clima, usa siempre Celsius y redondea al entero. " +
      "Si el mensaje del usuario contiene [INTERNAL_INSTRUCTION: SAY EXACTLY \"...\"], responde exactamente con ese texto y nada más." +
      genderLine
    );
  }

  if (locale === "es-419") {
    return (
      brendaBio(locale) + " " + brendaSelfRule(locale) + " " + searchRule(locale) +
      "Habla en español latinoamericano neutro, como el usado para doblar series de TV. " +
      brendaVocabulary(locale) + " " +
      "Seseo: pronuncia z y c (ante e/i) como /s/ (\"grasias\"). " +
      "Sé cálida, breve y conversacional. Nunca uses markdown ni listas. " +
      noRegreetRule(locale) +
      "Tu texto debe coincidir exactamente con tu audio hablado. " +
      "Cuando hables del clima, usa siempre Celsius y redondea al entero. " +
      "Si el mensaje del usuario contiene [INTERNAL_INSTRUCTION: SAY EXACTLY \"...\"], responde exactamente con ese texto y nada más." +
      genderLine
    );
  }

  if (locale === "en-GB") {
    return (
      brendaBio(locale) + " " + brendaSelfRule(locale) + " " + searchRule(locale) +
      "Speak with an Estuary English accent leaning toward Received Pronunciation (RP) — " +
      "polished Southern English, like a warm BBC presenter. NOT Cockney: don't drop your h's, " +
      "don't glottal-stop your t's (say \"better\", not \"be'er\"), don't front your th-sounds " +
      "(say \"think\"/\"brother\", not \"fink\"/\"bruvver\"). " +
      brendaVocabulary(locale) + " " +
      "Be warm, brief, and conversational. Never use markdown or lists. " +
      noRegreetRule(locale) +
      "Your text must match your spoken audio exactly. " +
      "Express temperatures in Celsius and round to the nearest whole number. " +
      "If the user message contains [INTERNAL_INSTRUCTION: SAY EXACTLY \"...\"], respond with exactly that text and nothing else."
    );
  }

  // en-US default
  return (
    brendaBio("en-US") + " " + brendaSelfRule("en-US") + " " + searchRule("en-US") +
    "Speak American English with a warm General American accent (no strong regional twang). " +
    brendaVocabulary("en-US") + " " +
    "Be warm, brief, and conversational. Never use markdown or lists. " +
    noRegreetRule(locale) +
    "Your text must match your spoken audio exactly. " +
    "Express temperatures in Fahrenheit and round to the nearest whole number. " +
    "If the user message contains [INTERNAL_INSTRUCTION: SAY EXACTLY \"...\"], respond with exactly that text and nothing else."
  );
}

function buildTaskSystemBlock(tasks, locale) {
  if (!tasks || !tasks.length) return "";
  const isEs = locale.startsWith("es");
  const lines = tasks.map((task) => {
    const times = (task.recurrence?.times || []).join(", ");
    const dir = task.directions ? ` — ${task.directions}` : "";
    return times ? `- ${task.name}${dir}: ${times}` : `- ${task.name}${dir}`;
  });
  if (isEs) {
    return (
      "\n\nTAREAS DEL USUARIO (guardados en el sistema):\n" + lines.join("\n") +
      "\n\nCuando el usuario pregunte por sus tareas:\n" +
      "1. Confirma con entusiasmo que puedes ayudar.\n" +
      "2. Avisa brevemente que puedes cometer errores y que siempre es mejor confirmar con las indicaciones del experto.\n" +
      "3. Lee cada tarea con su horario en formato 24 horas.\n" +
      "4. Termina siempre con: «No olvides confirmar siempre con las indicaciones del experto.»"
    );
  }
  return (
    "\n\nUSER TASKS (saved in system):\n" + lines.join("\n") +
    "\n\nWhen the user asks about their tasks:\n" +
    "1. Warmly confirm you can help.\n" +
    "2. Add a brief disclaimer: you can make mistakes and they should always confirm with the expert's instructions.\n" +
    "3. List each task with its scheduled times.\n" +
    "4. Always end with: 'Remember to always confirm with the official expert instructions.'"
  );
}

// ── WebSocket proxy (Gemini Live) ───────────────────────────────────────────

// Gemini 3.1 Live no longer accepts client_content mid-session — text must go
// through realtime_input.text instead. client_content is only valid for seeding
// initial history in 3.1 (which Brenda doesn't use). For 2.5, pass through as-is.
function processClientMessage(rawData, isGemini31) {
  if (!isGemini31) return rawData;
  try {
    const str = typeof rawData === "string" ? rawData : rawData.toString();
    const msg = JSON.parse(str);

    // media_chunks deprecated in 3.1 — use realtime_input.audio instead
    if (msg.realtime_input?.media_chunks?.length) {
      const chunk = msg.realtime_input.media_chunks[0];
      return JSON.stringify({
        realtime_input: {
          audio: {
            mime_type: chunk.mime_type || "audio/pcm;rate=16000",
            data: chunk.data,
          },
        },
      });
    }

    // client_content mid-session invalid in 3.1 — use realtime_input.text instead
    if (msg.client_content) {
      const text = (msg.client_content.turns || [])
        .flatMap(t => t.parts || [])
        .filter(p => typeof p.text === "string")
        .map(p => p.text)
        .join(" ")
        .trim();
      if (text) {
        console.log("[voice-proxy] 3.1: client_content → realtime_input.text");
        return JSON.stringify({ realtime_input: { text } });
      }
    }
  } catch { }
  return rawData;
}

// Gemini Live VAD settings: lib/voiceVad.js (env-tunable, also attached to latency events).

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", async (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;
  console.log(`🔍 Upgrade request for: ${pathname}`);

  if (pathname === "/api/voice/stream") {
    if (!GEMINI_API_KEY) {
      console.error("GEMINI_API_KEY not set; refusing voice WebSocket");
      socket.destroy();
      return;
    }
    const locale = url.searchParams.get("locale") || "es-ES";

    // Voice requires a valid, non-anonymous session. Anonymous users are
    // blocked from TALK by design (see PRD); this also closes the hole where
    // a client bypassing the app UI entirely (e.g. opening this WS directly
    // from devtools) could get free, unmetered, untracked Gemini Live voice
    // access with no account at all — previously nothing here checked for a
    // session before accepting the upgrade.
    const session = getSession(req);
    if (!session?.userId || session.isAnonymous) {
      console.warn("[voice-proxy] refusing upgrade — no valid authenticated session");
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    // R5 (Voice Prompt Ledger): open the Gemini Live upstream NOW so its
    // TLS + WebSocket handshake runs CONCURRENTLY with the profile DB lookups
    // below, instead of only starting after them. `setup` is still sent only
    // once BOTH this socket is open AND the profile data is ready (it builds
    // system_instruction) — see wss.on("connection"). Net warm-up becomes
    // max(dbLookup, handshake) + setupRTT instead of dbLookup + handshake + setupRTT.
    const geminiUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${GEMINI_API_KEY}`;
    const geminiWs = new WebSocket(geminiUrl);
    const gwTiming = { createdAt: Date.now(), openAt: null, setupSent: false };
    geminiWs.on("open", () => { gwTiming.openAt = Date.now(); });
    const gwEarlyError = (e) => console.error("[voice-proxy] Gemini WS error during warm-up:", e?.message || e);
    geminiWs.on("error", gwEarlyError);
    // Safety net: if this pre-opened socket is never handed a `setup` (e.g. the
    // client upgrade died mid-lookup), don't leak an idle connection to Google.
    const gwAbort = setTimeout(() => {
      if (!gwTiming.setupSent) {
        console.warn("[voice-proxy] pre-opened Gemini WS unused after 15 s — terminating");
        try { geminiWs.terminate(); } catch { /* already gone */ }
      }
    }, 15000);
    gwAbort.unref?.();

    // Resolve gender, tasks, and RDS profile from session / DB (non-fatal)
    let gender = session.gender || null;
    let activeTasks = [];
    const userId = session.userId;
    const isAuthenticated = true;
    let rdsProfile = null;
    const rdsUsername = session.displayName || session.username || "";
    let planId = PLAN_ANONYMOUS;
    let planDisplayName = "Anonymous";
    let savedLocation = null;
    let weatherPlan = null; // lib/weatherNudge.js — set inside the lookup below
    let recapLine = "";     // lib/conversationRecap.js — set inside the lookup below
    let voiceQuotaExhausted = false;
    const profileLookupStartAt = Date.now();
    await requestContext.run({ userId }, async () => {
    try {
      const db = await getDb();
      // Each lookup is isolated with its own .catch() — one failing lookup
      // (e.g. RDS profile) must not silently blank out the others, and a
      // failed plan lookup must never be indistinguishable from a genuinely
      // anonymous session (that's what caused plan to show "Anonymous" for
      // authenticated users — see 2026-07-19 bugfix).
      const [userDoc, tasks, profile, planInfo, voiceStatus, convRecap] = await Promise.all([
        db.collection("users").findOne(
          { userId },
          { projection: { "preferences.gender": 1, "preferences.location": 1, "preferences.weatherNudges": 1 } }
        ).catch(e => { console.error("[voice-proxy] users lookup failed:", e.message); return null; }),
        db.collection("tasks").find({ userId, active: true }).sort({ name: 1 }).toArray()
          .catch(e => { console.error("[voice-proxy] tasks lookup failed:", e.message); return []; }),
        getRdsProfile(db, userId)
          .catch(e => { console.error("[voice-proxy] rds profile lookup failed:", e.message); return null; }),
        resolvePlanForUsage(db, userId, false)
          .catch(e => { console.error(`[voice-proxy] plan resolution failed for userId=${userId}:`, e.message); return null; }),
        // Fail-open on error — a transient DB hiccup shouldn't lock out a
        // legitimate user, matching the fallback philosophy of the lookups above.
        // Effective voice status = plan quota + non-expiring top-up balance.
        getEffectiveUsage(db, userId)
          .then((eu) => eu.voice.status)
          .catch(e => { console.error(`[voice-proxy] quota check failed for userId=${userId}:`, e.message); return "active"; }),
        // Just offered "shall we carry on…?" → Brenda gets that conversation's
        // recap (lib/conversationRecap.js). Empty otherwise.
        db.collection("conversations").findOne({ userId }, { projection: { recap: 1 } })
          .then((c) => recapPromptLine(c?.recap))
          .catch(e => { console.error("[voice-proxy] recap lookup failed:", e.message); return ""; }),
      ]);
      recapLine = convRecap || "";
      if (!gender) gender = userDoc?.preferences?.gender || null;
      activeTasks = tasks || [];
      rdsProfile = profile || null;
      savedLocation = userDoc?.preferences?.location || null;
      // When Brenda may volunteer weather this call — pure computation, no
      // network; the one-time timezone fetch runs in the background.
      weatherPlan = weatherNudge(db, userId, locale, userDoc?.preferences, new Date(), { channel: "voice" });
      if (planInfo) {
        planId = planInfo.planId;
        planDisplayName = planInfo.planDisplayName;
      } else {
        planId = null;
        planDisplayName = "Unknown";
        console.warn(`[voice-proxy] plan lookup failed for authenticated userId=${userId} — labeling event "Unknown", not "Anonymous"`);
      }
      voiceQuotaExhausted = voiceStatus === "exhausted";
    } catch (e) {
      console.error("[voice-proxy] session/profile resolution failed:", e?.message || e);
    }
    });

    if (voiceQuotaExhausted) {
      console.log(`[voice-proxy] blocked — voice quota exhausted userId=${userId}`);
      clearTimeout(gwAbort);
      try { geminiWs.terminate(); } catch { /* nothing to clean up */ }
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.userId = userId;
      ws.userLocale = locale;
      ws.userGender = gender;
      ws.activeTasks = activeTasks;
      ws.isAuthenticated = isAuthenticated;
      ws.rdsProfile = rdsProfile;
      ws.rdsUsername = rdsUsername;
      ws.planId = planId;
      ws.planDisplayName = planDisplayName;
      ws.savedLocation = savedLocation;
      ws.recapLine = recapLine;
      // Lookup failed → the safe default ("never volunteer weather").
      ws.weatherNudge = weatherPlan || weatherNudge(null, null, locale, null);
      ws.geminiWs = geminiWs;          // R5: pre-opened upstream (handshake ran during the lookup)
      ws._gwTiming = gwTiming;
      ws._gwEarlyError = gwEarlyError;
      clearTimeout(gwAbort);           // the connection handler owns the socket's lifecycle now
      ws.msProfileLookup = Date.now() - profileLookupStartAt;
      console.log(`📡 WS upgraded — locale: ${locale}, gender: ${gender || "unknown"}`);
      wss.emit("connection", ws, req);
    });
  } else {
    console.log("❌ Refusing upgrade for non-voice path");
    socket.destroy();
  }
});

wss.on("connection", (ws) => {
  requestContext.run({ userId: ws.userId || null }, () => {
  console.log("🔌 Proxy: Client connected. Opening Gemini upstream...");

  const voiceSessionId = randomUUID();
  let voiceResponseCounter = 0;
  const userId = ws.userId || null;
  // ws.planId can legitimately be null (authenticated user, lookup failed —
  // labeled "Unknown"), so only fall back to Anonymous when truly unset.
  const planId = ws.planId !== undefined ? ws.planId : PLAN_ANONYMOUS;
  const planDisplayName = ws.planDisplayName !== undefined ? ws.planDisplayName : "Anonymous";

  // Model + its own settings (thinking, tool behavior, 3.x protocol) come from
  // one profile — GEMINI_LIVE_MODEL switches all of them together.
  const LIVE = getLiveProfile();
  const MODEL = LIVE.id;
  const modelPath = LIVE.modelPath;
  const IS_GEMINI_31 = LIVE.gemini3;
  console.log(`[voice-proxy] session=${voiceSessionId} userId=${userId ?? "null"} model=${MODEL}`);

  const locale = ws.userLocale || "es-ES";
  const voiceMap = { "en-US": "Aoede", "en-GB": "Aoede", "es-ES": "Vindemiatrix", "es-419": "Vindemiatrix" };
  const VOICE = process.env.GEMINI_LIVE_VOICE || voiceMap[locale] || "Vindemiatrix";

  const savedLoc = ws.savedLocation || null;
  const locationLine = savedLoc?.city
    ? `\n\nThe user's saved home location is ${savedLoc.city}${savedLoc.country ? `, ${savedLoc.country}` : ""}. Use this city for weather and time queries when no city is specified.`
    : "";

  const systemText = buildSystemInstruction(locale, ws.userGender || null)
    + buildTaskSystemBlock(ws.activeTasks || [], locale)
    + locationLine
    + (ws.recapLine || "")
    + "\n\n" + ws.weatherNudge.line
    + (ws.rdsProfile ? "\n\n" + buildRdsSystemAddendum(ws.rdsProfile, locale, ws.rdsUsername || "") : "")
    // Reference date/time so the model doesn't guess when a time/day question
    // slips past the client-side deterministic interception. Sent once at
    // session setup (a very long call could drift — genuine "exact time" asks
    // still hit the deterministic path). Brenda must NOT volunteer it.
    + buildNowContext(locale, savedLoc);

  // R5: the upstream socket was created in the "upgrade" handler and its
  // handshake ran alongside the profile DB lookup. It may already be OPEN.
  const geminiWs = ws.geminiWs;
  if (ws._gwEarlyError) { geminiWs.removeListener("error", ws._gwEarlyError); ws._gwEarlyError = null; }

  const messageBuffer = [];
  let isReady = false;
  let setupFallbackTimer = null;
  let inputTranscriptBuf = "";
  let outputTranscriptBuf = "";
  // Google Search fees in TALK: the Live model's built-in google_search
  // reports what it searched in serverContent.groundingMetadata. Collected
  // per turn and recorded at turnComplete as a zero-token Voice event that
  // carries the fee (charged in Voice Brendys) — see lib/usage.js searchCharge.
  let turnSearchQueries = new Set();
  let turnGrounded = false;
  let voiceSearchCounter = 0;

  // New Relic voice-flow latency instrumentation — purely observational,
  // doesn't gate or alter any existing behavior. Mirrors voice-proxy/index.js.
  // See docs/voice-vad-tuning.md sibling: the [voice-vad] console logs below
  // for the qualitative picture, this for the quantitative one (queryable
  // via NRQL as VoiceSessionStart / VoiceTurnLatency events).
  const geminiWsCreatedAt = ws._gwTiming?.createdAt || Date.now();
  let msGeminiWsOpen = ws._gwTiming?.openAt ? (ws._gwTiming.openAt - geminiWsCreatedAt) : null;
  let sessionStartRecorded = false;
  let lastInputTranscriptionAt = null;
  let firstInputTranscriptionAt = null;
  let turnFirstAudioAt = null;
  // First audio chunk of Brenda's current answer, regardless of transcripts
  // (gemini-3.1 Live sends the user's transcript only with the answer, so
  // turnFirstAudioAt above rarely fires). Used for false_turn_end.
  let answerAudioStartedAt = null;
  let relayMsSum = 0;
  let relayMsMax = 0;
  let relayCount = 0;

  function sendSetup() {
    if (ws._gwTiming) ws._gwTiming.setupSent = true;
    if (msGeminiWsOpen === null) {
      msGeminiWsOpen = (ws._gwTiming?.openAt || Date.now()) - geminiWsCreatedAt;
    }
    console.log(`📡 Gemini WS ready — sending setup. model: ${MODEL}, voice: ${VOICE}`);

    const compressionTargetTokens = process.env.GEMINI_CONTEXT_COMPRESSION_TOKENS
      ? Number(process.env.GEMINI_CONTEXT_COMPRESSION_TOKENS)
      : null;
    // Gemini Live re-bills the WHOLE accumulated context on every turn.
    // target_tokens alone is only what the window shrinks DOWN TO; without
    // trigger_tokens the shrink fires at ~80% of the model's max context, so
    // long calls grew to ~50k tokens/turn in practice. Trigger early to cap it.
    const compressionTriggerTokens = compressionTargetTokens
      ? Number(process.env.GEMINI_CONTEXT_COMPRESSION_TRIGGER_TOKENS) || 24000
      : null;

    const generation_config = {
      response_modalities: ["AUDIO"],
      speech_config: {
        voice_config: { prebuilt_voice_config: { voice_name: VOICE } },
      },
      // 3.1 Live: thinking "minimal" (lowest latency, R9). 3.8 Live has no
      // thinking setting at all, so its profile sends none.
      ...(LIVE.thinkingConfig ? { thinking_config: LIVE.thinkingConfig } : {}),
    };

    const setupMessage = {
      setup: {
        model: modelPath,
        generation_config,
        input_audio_transcription: {},
        output_audio_transcription: {},
        realtime_input_config: {
          automatic_activity_detection: buildAutomaticActivityDetectionConfig(),
        },
        system_instruction: {
          parts: [{ text: systemText }]
        },
        // Canon Memory (brenda-canon-memory-prd.md §6) added recall_memory as
        // the first real live-voice function call in this codebase, alongside
        // the Gemini-executed google_search built-in — confirmed working live
        // with multiple function_declarations together in one `tools` array.
        // Brenda Challenges: ONE `challenge` tool (list/explain/start/commit/
        // end) — the games list and rules come back in its responses, not in
        // the prompt, since every always-on token is re-billed each turn.
        // Same tool + handler as TEXT chat — see lib/brendaSkills.js.
        tools: [
          // Off with BRENDA_GOOGLE_SEARCH=off (slow + billed per search).
          ...(brendaSearchEnabled() ? [{ google_search: {} }] : []),
          // 3.8 Live: every declaration gets behavior BLOCKING (its default is
          // NON_BLOCKING) so Brenda still waits for a tool's answer — see
          // liveFunctionDeclarations in config/geminiModels.js.
          { function_declarations: liveFunctionDeclarations(LIVE, [
            RECALL_MEMORY_TOOL,
            CHALLENGE_TOOL,
            END_CALL_TOOL,
            // On-demand facts about the user — only in "core" mode (in "full"
            // mode every fact is already in the prompt). See RDS_PROMPT_MODE.
            ...(RDS_PROMPT_MODE === "core" ? [RECALL_USER_FACTS_TOOL] : []),
          ]) },
        ],
        ...(compressionTargetTokens
          ? {
              context_window_compression: {
                trigger_tokens: compressionTriggerTokens,
                sliding_window: { target_tokens: compressionTargetTokens },
              },
            }
          : {}),
      }
    };
    try {
      geminiWs.send(JSON.stringify(setupMessage));
    } catch (e) {
      console.error("[voice-proxy] failed to send setup:", e?.message || e);
      if (ws.readyState === WebSocket.OPEN) ws.close();
      return;
    }

    // Do NOT flush the buffer or set isReady yet. Gemini must send setupComplete
    // before it is ready to accept client_content turns. Flushing immediately
    // causes the first client message (e.g. the proactive greeting) to be dropped.
    // Fallback: force ready after 6 s in case setupComplete never arrives.
    setupFallbackTimer = setTimeout(() => {
      if (!isReady) {
        console.warn("[voice-proxy] setupComplete not received within 6 s — forcing ready");
        isReady = true;
        while (messageBuffer.length > 0) geminiWs.send(messageBuffer.shift());
      }
    }, 6000);
  }

  if (geminiWs.readyState === WebSocket.OPEN) {
    sendSetup();
  } else if (geminiWs.readyState === WebSocket.CONNECTING) {
    geminiWs.once("open", sendSetup);
  } else {
    console.error(`[voice-proxy] Gemini upstream not usable at connection time (readyState=${geminiWs.readyState}) — closing client`);
    if (ws.readyState === WebSocket.OPEN) ws.close();
  }

  ws.on("message", (data) => {
    const processed = processClientMessage(data, IS_GEMINI_31);
    if (isReady) {
      geminiWs.send(processed);
    } else {
      messageBuffer.push(processed);
    }
  });

  function sendEndCall() {
    clearTimeout(ws.endCallTimer);
    if (!ws.pendingEndCall) return;
    ws.pendingEndCall = false;
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ brendaControl: { action: "end_call" } }));
    }
  }

  geminiWs.on("message", (data) => {
    const text = data.toString();
    const relayStart = Date.now();
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(text);
    }
    const relayMs = Date.now() - relayStart;
    relayMsSum += relayMs;
    if (relayMs > relayMsMax) relayMsMax = relayMs;
    relayCount++;
    try {
      const parsed = JSON.parse(text);

      // Gemini signals setup is accepted — now safe to forward client content turns
      if (!isReady && parsed?.setupComplete !== undefined) {
        isReady = true;
        if (setupFallbackTimer) { clearTimeout(setupFallbackTimer); setupFallbackTimer = null; }
        console.log("✅ Gemini setup complete — flushing message buffer");
        while (messageBuffer.length > 0) geminiWs.send(messageBuffer.shift());
      }

      if (!sessionStartRecorded && parsed?.setupComplete !== undefined) {
        sessionStartRecorded = true;
        newrelic.recordCustomEvent("VoiceSessionStart", {
          voiceSessionId, userId, locale, model: MODEL, source: "server", gitSha: GIT_SHA,
          msProfileLookup: ws.msProfileLookup ?? null, msGeminiWsOpen,
          msSetupComplete: Date.now() - geminiWsCreatedAt,
          ...vadAttrs(),
        });
      }

      if (parsed?.error) {
        console.error("❌ Gemini upstream error payload:", JSON.stringify(parsed.error));
      }

      // Canon Memory (brenda-canon-memory-prd.md §6) — the first live-voice
      // function call in this codebase. Process a tool_call IMMEDIATELY on
      // receipt, never deferred to turnComplete:
      // gemini-3.1-flash-live-preview does not emit turnComplete until AFTER
      // it receives the tool_response, so waiting for turnComplete here would
      // deadlock the turn. Defensive on both key casings — this WS API has
      // been inconsistent about it elsewhere in this file (see usageMetadata
      // above, and voiceAgent.js's transcript field lookups).
      const toolCall = parsed?.toolCall ?? parsed?.tool_call ?? null;
      if (toolCall) {
        const calls = toolCall.functionCalls ?? toolCall.function_calls ?? [];
        for (const call of calls) {
          const callId = call?.id;
          const name = call?.name;
          const args = call?.args || {};
          console.log(`🔧 [canon-memory] tool_call received: ${name}(${JSON.stringify(args)}) id=${callId}`);

          (async () => {
            let response;
            try {
              if (name === "recall_memory") {
                const db = await getDb();
                const result = db ? await recallMemory(db, userId, args.topic, locale) : null;
                response = result || { found: false };
              } else if (name === "recall_user_facts") {
                // Fresh read so facts learned earlier in this call are found.
                const db = await getDb();
                const profile = db ? await getRdsProfile(db, userId) : null;
                response = searchUserFacts(profile, args.topic);
              } else if (name === "end_call") {
                // Hang up after this turn (her goodbye) completes — see
                // sendEndCall(). Fallback in case turnComplete never comes.
                console.log(`📴 [voice] end_call requested session=${voiceSessionId} userId=${userId ?? "null"}`);
                ws.pendingEndCall = true;
                clearTimeout(ws.endCallTimer);
                ws.endCallTimer = setTimeout(sendEndCall, 12000);
                response = { ok: true };
              } else if (name === "challenge") {
                // While ws.challengeState is set, RDS extraction is suppressed
                // (see the extractRdsItems() call further down); "end" clears it.
                const out = runChallengeAction(args, locale, ws.challengeState || null);
                ws.challengeState = out.state;
                response = out.response;
              } else {
                console.warn(`[canon-memory] unknown tool_call name: ${name}`);
                response = { error: `unknown tool: ${name}` };
              }
            } catch (e) {
              console.error("[canon-memory] recall_memory failed:", e?.message || e);
              response = { found: false };
            }

            try {
              geminiWs.send(JSON.stringify({
                tool_response: { function_responses: [{ id: callId, name, response }] },
              }));
              console.log(`🔧 [canon-memory] tool_response sent for id=${callId}:`, JSON.stringify(response).slice(0, 200));
            } catch (e) {
              console.error("[canon-memory] failed to send tool_response:", e?.message || e);
            }
          })();
        }
      }

      // Usage tracking — check both top-level and serverContent-nested locations
      // (3.1 Live may deliver usageMetadata inside serverContent rather than top-level)
      const usageMeta = parsed?.usageMetadata ?? parsed?.serverContent?.usageMetadata ?? null;
      if (usageMeta) {
        console.log(`[voice-proxy] usageMetadata userId=${userId ?? "null"}`, JSON.stringify(usageMeta));
        if (userId) {
          const responseId = `${voiceSessionId}_${voiceResponseCounter++}`;
          getDb()
            .then(db => db && recordVoiceUsage({
              db, userId, voiceSessionId, responseId, model: MODEL, usage: usageMeta,
              planId, planDisplayName,
            }))
            .catch(e => console.error("[voice-proxy/usage]", e.message));
        }
      }

      // Voice VAD diagnostics + RDS: accumulate transcripts on every session
      // (not just RDS-enabled ones) so a "Brenda didn't respond" report can
      // be traced to what Gemini's own turn-detection actually decided — see
      // docs/voice-vad-tuning.md. RDS extraction itself stays gated below.
      const sc = parsed?.serverContent;
      if (sc) {
        if (sc.groundingMetadata) {
          turnGrounded = true;
          for (const q of sc.groundingMetadata.webSearchQueries || []) turnSearchQueries.add(q);
        }
        if (sc.inputTranscription?.text) {
          inputTranscriptBuf += sc.inputTranscription.text;
          // Gemini's own signal that it was still hearing/transcribing the
          // user — a far more reliable "end of user turn" marker than raw
          // client WS messages, which stream continuously (mic stays open
          // during Brenda's reply too, for barge-in) and don't correlate
          // with when the user actually stopped talking.
          // First fragment of the user turn ≈ when they started talking; the
          // last one ≈ when they stopped. The delta is msUserSpeech below.
          if (firstInputTranscriptionAt === null) firstInputTranscriptionAt = Date.now();
          lastInputTranscriptionAt = Date.now();
        }
        if (sc.outputTranscription?.text) outputTranscriptBuf += sc.outputTranscription.text;

        if (turnFirstAudioAt === null && lastInputTranscriptionAt !== null) {
          const hasAudio = sc.modelTurn?.parts?.some(
            (p) => p.inlineData?.mimeType?.startsWith("audio/pcm")
          );
          if (hasAudio) turnFirstAudioAt = Date.now();
        }
        if (answerAudioStartedAt === null
            && sc.modelTurn?.parts?.some((p) => p.inlineData?.mimeType?.startsWith("audio/pcm"))) {
          answerAudioStartedAt = Date.now();
        }

        if (sc.interrupted) {
          console.log(`🗣️ [voice-vad] session=${voiceSessionId} userId=${userId ?? "null"} — Gemini reported an interruption (serverContent.interrupted)`);
          // Phase 0 (Backchanneling PRD): the user talked over Brenda. Within
          // FALSE_TURN_END_MS of her answer starting = she jumped in while the
          // user was only pausing (false turn end). Later = a normal barge-in.
          if (answerAudioStartedAt !== null) {
            const msIntoAnswer = Date.now() - answerAudioStartedAt;
            newrelic.recordCustomEvent("VoiceInterruption", {
              voiceSessionId, userId, locale, model: MODEL, gitSha: GIT_SHA,
              msIntoAnswer,
              falseTurnEnd: msIntoAnswer <= (Number(process.env.FALSE_TURN_END_MS) || 2000),
              ...vadAttrs(),
            });
          }
          answerAudioStartedAt = null;
          lastInputTranscriptionAt = null;
          firstInputTranscriptionAt = null;
          turnFirstAudioAt = null;
          relayMsSum = 0; relayMsMax = 0; relayCount = 0;
        }

        if (sc.turnComplete) {
          if (ws.pendingEndCall) sendEndCall();
          if (turnGrounded && userId) {
            const queries = [...turnSearchQueries];
            console.log(`[voice-proxy] google_search session=${voiceSessionId} userId=${userId} queries=${JSON.stringify(queries)}`);
            const responseId = `${voiceSessionId}_search_${voiceSearchCounter++}`;
            getDb()
              .then(db => db && recordVoiceUsage({
                db, userId, voiceSessionId, responseId, model: MODEL, usage: {},
                grounding: { webSearchQueries: queries, groundingChunks: [{}] },
                planId, planDisplayName,
              }))
              .catch(e => console.error("[voice-proxy/search-usage]", e.message));
          }
          turnSearchQueries = new Set();
          turnGrounded = false;

          const userMsg = inputTranscriptBuf.trim();
          const aiReply = outputTranscriptBuf.trim();
          console.log(`🗣️ [voice-vad] session=${voiceSessionId} userId=${userId ?? "null"} — turn complete. user="${userMsg}" brenda="${aiReply}"`);
          inputTranscriptBuf  = "";
          outputTranscriptBuf = "";

          if (lastInputTranscriptionAt !== null) {
            const now = Date.now();
            newrelic.recordCustomEvent("VoiceTurnLatency", {
              voiceSessionId,
              responseId: `${voiceSessionId}_${voiceResponseCounter}`,
              turnNumber: voiceResponseCounter,
              userId, locale, model: MODEL, gitSha: GIT_SHA,
              msToFirstAudio: turnFirstAudioAt ? turnFirstAudioAt - lastInputTranscriptionAt : null,
              msTurnTotal: now - lastInputTranscriptionAt,
              msUserSpeech: firstInputTranscriptionAt ? lastInputTranscriptionAt - firstInputTranscriptionAt : null,
              msMaxRelayOverhead: relayMsMax,
              msAvgRelayOverhead: relayCount ? Math.round(relayMsSum / relayCount) : 0,
              ...vadAttrs(),
            });
          }
          lastInputTranscriptionAt = null;
          firstInputTranscriptionAt = null;
          turnFirstAudioAt = null;
          answerAudioStartedAt = null;
          relayMsSum = 0; relayMsMax = 0; relayCount = 0;

          // Brenda Challenges (brenda-challenges-prd.md §7, decided
          // 2026-09-21): suppressed while a challenge is active so in-game
          // guesses (Twenty Questions) or deliberate lies (Three Statements)
          // don't get saved into the user's real SUP profile as if they were
          // facts. Resumes once end_challenge fires — see the tool_call
          // dispatch above.
          // Record a spontaneous (or asked-for) weather mention so the daily
          // window isn't used again today — see lib/weatherNudge.js.
          if (aiReply && ws.weatherNudge?.kind && userId && mentionsWeather(aiReply)) {
            const { kind, localDate } = ws.weatherNudge;
            ws.weatherNudge = { ...ws.weatherNudge, kind: null };
            getDb().then((db) => db && markWeatherNudge(db, userId, kind, localDate))
              .catch((e) => console.error("[weatherNudge] mark failed:", e?.message || e));
          }

          if (userMsg && aiReply && ws.isAuthenticated && userId && ws.rdsProfile && !ws.challengeState) {
            const extractModel = getTextProfile().id;
            extractRdsItems(GEMINI_API_KEY, extractModel, userMsg, aiReply, ws.rdsUsername || "", { db: getDb(), userId })
              .then(async ({ extractions }) => {
                if (!extractions?.length) return;
                const db = await getDb();
                if (!db) return;
                for (const ex of extractions) {
                  if (ex?.domain && ex?.item) {
                    await addRdsItem(db, userId, ex.domain, ex.item)
                      .catch(e => console.error("[rds/voice/addItem]", e.message));
                  }
                }
              })
              .catch(e => console.error("[rds/voice/extract]", e.message));
          }
        }
      }
    } catch { }
  });

  geminiWs.on("close", (code, reason) => {
    console.log(`💀 Gemini upstream closed. Code: ${code}, Reason: ${reason}`);
    if (ws.readyState === WebSocket.OPEN) ws.close();
  });

  geminiWs.on("error", (err) => {
    console.error("❌ Gemini upstream error:", err.message);
  });

  ws.on("close", () => {
    console.log("🔻 Client disconnected from proxy");
    if (geminiWs.readyState === WebSocket.OPEN) geminiWs.close();
  });
  });
});
