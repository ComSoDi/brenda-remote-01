// scripts/smoke-models.js — npm run smoke:models [-- live|text]
// Calls Gemini once per model profile (old and new) with the same settings
// Brenda uses, and reports what came back. Real API calls (a few cents), NO
// database access. Model migration PRD, Phase 2 "smoke script".
//
// TEXT: one plain reply + one JSON reply per text profile.
// LIVE: per Live profile — setup like server.js (voice, transcription, tools
//       with the profile's behavior), one typed user turn that needs a tool,
//       answers the tool call, then waits for audio + Brenda's transcript +
//       turnComplete. (Typed input, so there's no input transcription to check.)

import WebSocket from "ws";
import {
  getLiveProfile, getTextProfile, liveFunctionDeclarations, textGenerationConfig,
} from "../config/geminiModels.js";

const KEY = process.env.GEMINI_API_KEY;
if (!KEY) { console.error("GEMINI_API_KEY not set"); process.exit(1); }
const only = process.argv[2];

const TEXT_MODELS = ["gemini-2.5-flash", "gemini-3.5-flash-lite"];
const LIVE_MODELS = ["gemini-3.1-flash-live-preview", "gemini-3.8-live"];

async function textCall(profile, body) {
  const t0 = Date.now();
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${profile.id}:generateContent?key=${KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const data = await r.json().catch(() => ({}));
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join("").trim();
  return { ok: r.ok, status: r.status, ms: Date.now() - t0, text, error: data?.error?.message, usage: data?.usageMetadata };
}

async function smokeText(id) {
  const p = getTextProfile(id);
  const plain = await textCall(p, {
    systemInstruction: { parts: [{ text: "Eres Brenda, una señora mayor muy simpática de Madrid. Responde en 1-2 frases, sin markdown." }] },
    contents: [{ role: "user", parts: [{ text: "Hola Brenda, hoy me duele un poco la rodilla." }] }],
    generationConfig: textGenerationConfig(p, { temperature: 0.7, thinking: "chat" }),
  });
  const json = await textCall(p, {
    contents: [{ role: "user", parts: [{ text: 'Return JSON {"topic": string} for: "We talked about my grandson\'s football match."' }] }],
    generationConfig: textGenerationConfig(p, { temperature: 0.2, responseMimeType: "application/json", thinking: "off" }),
  });
  let jsonOk = false;
  try { jsonOk = typeof JSON.parse(json.text).topic === "string"; } catch { /* reported below */ }
  const u = plain.usage || {};
  console.log(`\n[text] ${id}`);
  console.log(`  plain: ${plain.ok ? "OK" : "FAIL " + plain.status} ${plain.ms} ms — ${plain.ok ? JSON.stringify(plain.text) : plain.error}`);
  console.log(`         tokens in ${u.promptTokenCount ?? "?"} / out ${u.candidatesTokenCount ?? "?"} / thinking ${u.thoughtsTokenCount ?? 0}`);
  console.log(`  json:  ${json.ok && jsonOk ? "OK" : "FAIL " + json.status} ${json.ms} ms — ${json.ok ? json.text : json.error}`);
  return plain.ok && json.ok && jsonOk;
}

const TOOL = {
  name: "list_games",
  description: "List the games Brenda can play. ALWAYS call this before naming any game.",
  parameters: { type: "object", properties: {} },
};

function smokeLive(id) {
  const p = getLiveProfile(id);
  return new Promise((resolve) => {
    const t0 = Date.now();
    const res = { setup: false, toolCall: false, audioChunks: 0, transcript: "", turnComplete: false, firstAudioMs: null, error: null };
    const ws = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${KEY}`);
    const done = (why) => {
      clearTimeout(timer);
      try { ws.close(); } catch { /* already closed */ }
      res.ms = Date.now() - t0; res.end = why;
      resolve(res);
    };
    const timer = setTimeout(() => done("timeout 45 s"), 45000);
    ws.on("open", () => ws.send(JSON.stringify({
      setup: {
        model: p.modelPath,
        generation_config: {
          response_modalities: ["AUDIO"],
          speech_config: { voice_config: { prebuilt_voice_config: { voice_name: "Vindemiatrix" } } },
          ...(p.thinkingConfig ? { thinking_config: p.thinkingConfig } : {}),
        },
        input_audio_transcription: {},
        output_audio_transcription: {},
        system_instruction: { parts: [{ text: "Eres Brenda, una señora mayor muy simpática de Madrid. Habla español de España. Sé breve." }] },
        tools: [{ function_declarations: liveFunctionDeclarations(p, [TOOL]) }],
      },
    })));
    ws.on("message", (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.setupComplete) {
        res.setup = true;
        // Same path server.js uses on 3.x: typed text goes as realtime_input.text.
        ws.send(JSON.stringify({ realtime_input: { text: "Hola Brenda, ¿a qué juegos sabes jugar?" } }));
      }
      for (const fc of m.toolCall?.functionCalls || []) {
        res.toolCall = true;
        ws.send(JSON.stringify({ tool_response: { function_responses: [{ id: fc.id, name: fc.name, response: { games: ["Veinte preguntas", "Tres afirmaciones", "Memoria de Brenda"] } }] } }));
      }
      const sc = m.serverContent;
      for (const part of sc?.modelTurn?.parts || []) {
        if (part.inlineData?.data) { res.audioChunks++; res.firstAudioMs ??= Date.now() - t0; }
      }
      if (sc?.outputTranscription?.text) res.transcript += sc.outputTranscription.text;
      if (sc?.turnComplete && res.audioChunks > 0) { res.turnComplete = true; done("turnComplete"); }
    });
    ws.on("close", (code, reason) => { if (!res.end) { res.error = `closed ${code} ${reason}`; done("closed"); } });
    ws.on("error", (e) => { res.error = e.message; done("error"); });
  });
}

let allOk = true;
if (only !== "live") for (const id of TEXT_MODELS) allOk = (await smokeText(id)) && allOk;
if (only !== "text") for (const id of LIVE_MODELS) {
  const r = await smokeLive(id);
  const ok = r.setup && r.toolCall && r.audioChunks > 0 && r.transcript.trim() && r.turnComplete;
  allOk = ok && allOk;
  console.log(`\n[live] ${id}: ${ok ? "OK" : "FAIL"} — ${r.end}${r.error ? " — " + r.error : ""}`);
  console.log(`  setup ${r.setup} · tool call ${r.toolCall} · audio chunks ${r.audioChunks} · first audio ${r.firstAudioMs ?? "-"} ms · total ${r.ms} ms`);
  console.log(`  Brenda said: ${JSON.stringify(r.transcript.trim())}`);
}
console.log(`\n${allOk ? "ALL OK" : "SOME CHECKS FAILED"}`);
process.exit(allOk ? 0 : 1);
