require("dotenv").config();
const TelegramBot = require("node-telegram-bot-api");
const Anthropic = require("@anthropic-ai/sdk");
const fs = require("fs");
const path = require("path");
const https = require("https");

const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: true });
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ── Conversation state ──────────────────────────────────────────────────────
// state[chatId] = { step, jobNumber, timeOnSite, scopeNotes, partsInput, partsType }
const state = {};

const STEPS = {
  IDLE: "idle",
  AWAIT_JOB: "await_job",
  AWAIT_TIME: "await_time",
  AWAIT_SCOPE: "await_scope",
  AWAIT_PARTS: "await_parts",
  PROCESSING: "processing",
};

// ── System prompt ───────────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are a field notes assistant for Foundry Electric, a professional electrical contracting company in Utah.

Your job is to take raw technician input and produce two clean, professional invoice-ready outputs:

1. SCOPE OF WORK — a bulleted list of completed work in past tense, customer-facing language
2. PARTS USED — a clean list of materials used (derived from the tech's parts list or photo description)

SCOPE RULES:
- Always past tense: "Installed," "Replaced," "Ran," "Connected" — never present or future
- One bullet per distinct task
- Professional, accessible language — write for a homeowner, not an electrician
- No NEC code references, no part numbers, no SKUs, no unit quantities
- Focus on outcomes: what was accomplished, restored, upgraded, or resolved
- Correct all spelling silently

PARTS RULES:
- List each part type cleanly (e.g. "20A AFCI breaker", "4-inch square box", "15A duplex receptacle")
- No SKUs or supplier codes
- Combine duplicates with quantity (e.g. "3x 20A AFCI breaker")
- If parts input is a photo description, extract and list the items visible

TRANSLATE SHORTHAND:
- "ran a home run" → "Installed a dedicated circuit from [location] to the main panel"
- "fished" → "Routed new wiring through finished walls/ceilings"
- "cut in box" → "Installed a retrofit electrical box"
- "made up" → "Completed final connections and terminations"
- "toned out" → "Troubleshot and traced the circuit"
- "j box" → "junction box"
- "recep" → "receptacle"
- "SW" → "switch"

OUTPUT FORMAT — always respond in exactly this structure:

📋 JOB #[number] | [time on site]

SCOPE OF WORK:
• [past-tense task]
• [past-tense task]

PARTS USED:
• [item]
• [item]

If any scope item is ambiguous, flag it with ⚑ VERIFY: [reason]`;

// ── Helpers ─────────────────────────────────────────────────────────────────
function resetState(chatId) {
  state[chatId] = {
    step: STEPS.IDLE,
    jobNumber: null,
    timeOnSite: null,
    scopeNotes: null,
    partsInput: null,
    partsType: null,
  };
}

async function downloadFile(fileId) {
  const file = await bot.getFile(fileId);
  const url = `https://api.telegram.org/file/bot${process.env.TELEGRAM_BOT_TOKEN}/${file.file_path}`;
  return new Promise((resolve, reject) => {
    const chunks = [];
    https.get(url, (res) => {
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });
  });
}

async function processAndSend(chatId) {
  const s = state[chatId];
  state[chatId].step = STEPS.PROCESSING;

  await bot.sendMessage(chatId, "⚡ Processing your notes...");

  try {
    let userContent;

    if (s.partsType === "photo") {
      // Send image + text to Claude
      userContent = [
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/jpeg",
            data: s.partsInput,
          },
        },
        {
          type: "text",
          text: `Job Number: ${s.jobNumber}
Time on Site: ${s.timeOnSite}
Scope / Work Performed: ${s.scopeNotes}
Parts: The photo above shows the parts used on this job. Please identify and list them.`,
        },
      ];
    } else {
      userContent = `Job Number: ${s.jobNumber}
Time on Site: ${s.timeOnSite}
Scope / Work Performed: ${s.scopeNotes}
Parts List: ${s.partsInput}`;
    }

    const response = await anthropic.messages.create({
      model: "claude-opus-4-5",
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: userContent }],
    });

    const output = response.content[0].text;
    await bot.sendMessage(chatId, output);
    await bot.sendMessage(
      chatId,
      "✅ Done! Copy the above into Service Fusion.\n\nSend /start to log another job."
    );
  } catch (err) {
    console.error(err);
    await bot.sendMessage(
      chatId,
      "❌ Something went wrong. Try /start to begin again."
    );
  }

  resetState(chatId);
}

// ── Bot flow ─────────────────────────────────────────────────────────────────
bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  resetState(chatId);
  state[chatId].step = STEPS.AWAIT_JOB;
  bot.sendMessage(
    chatId,
    "👋 Welcome to Foundry Field Notes!\n\nWhat's the *job number*?",
    { parse_mode: "Markdown" }
  );
});

bot.on("message", async (msg) => {
  const chatId = msg.chat.id;
  const text = msg.text || "";

  // Ignore commands
  if (text.startsWith("/")) return;

  // Initialize if no state
  if (!state[chatId]) resetState(chatId);

  const s = state[chatId];

  // ── Step: Job Number
  if (s.step === STEPS.AWAIT_JOB) {
    s.jobNumber = text.trim();
    s.step = STEPS.AWAIT_TIME;
    return bot.sendMessage(chatId, "⏱ What time did you arrive and leave? (e.g. 8am to 11:30am)");
  }

  // ── Step: Time on Site
  if (s.step === STEPS.AWAIT_TIME) {
    const input = text.trim();

    // Try to parse "8am to 11:30am", "8:00 - 11:30", "8 to 11:30am", etc.
    const match = input.match(
      /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|-)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i
    );

    if (match) {
      let [, sh, sm, sAmPm, eh, em, eAmPm] = match;
      sh = parseInt(sh); sm = parseInt(sm || 0);
      eh = parseInt(eh); em = parseInt(em || 0);

      // Resolve am/pm — if only one is specified, infer the other
      sAmPm = (sAmPm || eAmPm || "").toLowerCase();
      eAmPm = (eAmPm || "").toLowerCase();

      // Convert to 24h
      if (sAmPm === "pm" && sh !== 12) sh += 12;
      if (sAmPm === "am" && sh === 12) sh = 0;
      if (eAmPm === "pm" && eh !== 12) eh += 12;
      if (eAmPm === "am" && eh === 12) eh = 0;
      // If no am/pm on end time, assume same period as start
      if (!eAmPm && eh < sh) eh += 12;

      const startMins = sh * 60 + sm;
      const endMins = eh * 60 + em;
      const totalMins = endMins - startMins;

      if (totalMins > 0) {
        const hrs = Math.floor(totalMins / 60);
        const mins = totalMins % 60;
        const totalLabel = mins === 0 ? `${hrs} hr${hrs !== 1 ? "s" : ""}` : `${hrs} hr${hrs !== 1 ? "s" : ""} ${mins} min`;

        // Format display times
        const fmtTime = (h, m) => {
          const period = h >= 12 ? "PM" : "AM";
          const displayH = h % 12 || 12;
          return `${displayH}:${String(m).padStart(2, "0")} ${period}`;
        };

        s.timeOnSite = `${fmtTime(sh, sm)} – ${fmtTime(eh, em)} (${totalLabel})`;
      } else {
        s.timeOnSite = input;
      }
    } else {
      // Couldn't parse — store as-is
      s.timeOnSite = input;
    }

    s.step = STEPS.AWAIT_SCOPE;
    return bot.sendMessage(
      chatId,
      "🔧 Describe the work you did. Speak it or type it — rough notes are fine."
    );
  }

  // ── Step: Scope of Work
  if (s.step === STEPS.AWAIT_SCOPE) {
    s.scopeNotes = text.trim();
    s.step = STEPS.AWAIT_PARTS;
    return bot.sendMessage(
      chatId,
      "📦 What parts did you use?\n\nYou can:\n• Type a list\n• Speak them\n• Send a *photo* of your parts",
      { parse_mode: "Markdown" }
    );
  }

  // ── Step: Parts (text or voice)
  if (s.step === STEPS.AWAIT_PARTS) {
    // Handle voice note
    if (msg.voice) {
      s.partsInput = "[voice note received — parts listed verbally by tech, transcription not available in this version]";
      s.partsType = "text";
      return processAndSend(chatId);
    }

    s.partsInput = text.trim();
    s.partsType = "text";
    return processAndSend(chatId);
  }
});

// ── Step: Parts photo
bot.on("photo", async (msg) => {
  const chatId = msg.chat.id;
  if (!state[chatId]) resetState(chatId);
  const s = state[chatId];

  if (s.step === STEPS.AWAIT_PARTS) {
    try {
      await bot.sendMessage(chatId, "📸 Got the photo, analyzing parts...");
      const photos = msg.photo;
      const largest = photos[photos.length - 1];
      const imageBuffer = await downloadFile(largest.file_id);
      s.partsInput = imageBuffer.toString("base64");
      s.partsType = "photo";
      return processAndSend(chatId);
    } catch (err) {
      console.error(err);
      return bot.sendMessage(
        chatId,
        "❌ Couldn't process the photo. Try typing your parts list instead."
      );
    }
  }
});

console.log("🔌 Foundry Field Notes bot is running...");
