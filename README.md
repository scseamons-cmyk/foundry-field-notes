# Foundry Field Notes Bot

Telegram bot for Foundry Electric field techs. Guides the tech through a 4-step flow, then uses Claude to produce invoice-ready scope and parts list output.

---

## Flow

1. `/start` → Bot asks for job number
2. Bot asks for time on site
3. Bot asks for scope of work (type or speak)
4. Bot asks for parts used (type, speak, or photo)
5. Claude processes → outputs formatted scope + parts list

---

## Deploy to Railway (Free)

### Step 1 — Push to GitHub
1. Create a free GitHub account if you don't have one
2. Create a new repository called `foundry-field-notes`
3. Upload these three files: `index.js`, `package.json`, `.env.example`

### Step 2 — Deploy on Railway
1. Go to [railway.app](https://railway.app) and sign in with GitHub
2. Click **New Project** → **Deploy from GitHub repo**
3. Select your `foundry-field-notes` repo
4. Railway will detect Node.js automatically

### Step 3 — Add Environment Variables
In Railway, go to your project → **Variables** tab → add:

```
TELEGRAM_BOT_TOKEN    = (from @BotFather)
ANTHROPIC_API_KEY     = (from console.anthropic.com)
```

### Step 4 — Deploy
Click **Deploy**. Railway starts the bot. You'll see logs confirming:
```
🔌 Foundry Field Notes bot is running...
```

That's it — your bot is live.

---

## Test It

1. Open Telegram
2. Search for your bot by the name you gave @BotFather
3. Send `/start`
4. Walk through the flow

---

## Expected Output Format

```
📋 JOB #1042 | 2.5 hours

SCOPE OF WORK:
• Replaced faulty 20-amp breaker in main panel serving the kitchen circuits; restored full power to all kitchen outlets and appliances.
• Installed dedicated 20-amp GFCI-protected circuit for the new dishwasher.

PARTS USED:
• 1x 20A single-pole breaker
• 1x 20A GFCI receptacle
• 1x 20A single-pole AFCI breaker
```

---

## Costs

- Railway free tier: $0/month for low usage
- Anthropic API: ~$0.01–0.03 per job submission (negligible)
