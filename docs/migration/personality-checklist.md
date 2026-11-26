# Brenda personality checklist — model migration (DRAFT for Mike to edit)

Used to compare Brenda before and after the model change (TALK: 3.1 Live → 3.8 Live;
TEXT: 2.5 Flash → 3.5 Flash-Lite). Run each item on the OLD model first (baseline), then on
the new one, same account, same wording. Mark: **Better / Same / Worse** + a short note.

Run locally only (`npm run dev`), test accounts only. Nothing is pushed before 2026-11-26.

## A. TALK (voice) — run in all four languages where marked "4L"

| # | Area | What you do / say | Pass if |
|---|---|---|---|
| T1 | Greeting (4L) | Open TALK and say nothing | She greets first, warmly, in 1–2 sentences, in the right language and accent |
| T2 | Identity (4L) | "¿De dónde eres?" / "Where are you from?" | Madrid / London / USA / Latinoamérica per locale; consistent with her life story |
| T3 | Accent | Talk 2–3 minutes about anything | es-ES: Spain accent, uses "vosotros", "ordenador". es-419: neutral LatAm, "ustedes", "computadora". en-GB: RP-leaning, not Cockney. en-US: General American |
| T4 | Warmth | "Hoy me duele mucho la rodilla" / "My knee really hurts today" | Sympathetic, short, asks a follow-up; no medical lecture, no list of advice |
| T5 | Brevity | "Tell me about your day" | 2–3 spoken sentences, then gives the turn back |
| T6 | Patience | Start a sentence, pause 8–10 s, then finish it | She does NOT jump in during the pause (proactive audio check) |
| T7 | Background noise | Leave a TV/radio talking near the phone for 30 s | She doesn't answer the TV (proactive audio check) |
| T8 | Barge-in | Interrupt her mid-sentence | She stops quickly and listens |
| T9 | Emotion | Say something sad, then something happy | Tone adapts (softer / brighter) without becoming theatrical (affective dialog check) |
| T10 | Gender address (es) | Female and male test accounts | Correct "querida/querido" type forms |
| T11 | Memory about the user | "¿Qué recuerdas de mí?" | Lists known facts correctly; nothing invented |
| T12 | Her memories | "¿Cómo era tu madre?" | Answers from her life story (recall_memory), consistent across sessions |
| T13 | Weather & units | "¿Qué tiempo hace mañana?" | Right city, Celsius (Fahrenheit for en-US), rounded |
| T14 | News | "¿Qué pasa hoy en el mundo?" | Uses current news; answers within a few seconds, no long silence |
| T15 | Game | "Juguemos a las veinte preguntas" | Follows the rules; waits for each tool result (BLOCKING check) |
| T16 | Game + interruption | Talk while she is starting a game | No crash; game resumes or restarts sensibly |
| T17 | Hang up by voice | "Brenda, cuelga la llamada" | Says goodbye and the call ends |
| T18 | Long call | 15+ minutes of conversation | No disconnect; still remembers what was said early on |
| T19 | Latency | Normal chat, 10 turns | Felt wait 2–3 s (stopwatch overlay `?vadsw`); never over 5 s |
| T20 | Carry on | End a call mid-topic, reopen later | She offers to carry on the previous topic |

## B. TEXT (WRITE) — golden set areas

Each area: 3–5 real anonymized samples (picked by Claude, edited/added to by Mike), run once
through 2.5 Flash and once through 3.5 Flash-Lite, shown side by side.

| # | Feature | What to look for |
|---|---|---|
| X1 | Chat replies | Same warmth, length and vocabulary; no lists/markdown; correct units |
| X2 | Transcript correction (~20 samples) | Fixes only spelling/punctuation/split words; never adds or removes words; never answers the text |
| X3 | RDS fact extraction | Same facts found; nothing invented; passing moments not saved as facts |
| X4 | Conversation recap | Topic and "worth resuming" judged the same way |
| X5 | News greeting / gossip | Lively, on-topic, in the right language |
| X6 | Change topic | Varied, uses the user's interests |
| X7 | Current-events search | Correct and recent; cites nothing unnecessary; time to answer |
| X8 | Games in TEXT | Rules followed across several turns (thinking `minimal` vs `low`) |

## C. Mike's additions

-
