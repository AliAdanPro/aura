# Aura

A personal AI stylist with one superpower: **it never forgets.**

It's a chat. You talk to it normally — *"I bought a black Puma hoodie"*, *"I'm 178cm"*, *"I've gone
off blue"* — and it works out what matters, saves it to your own database, and uses it forever. You
never have to say the same thing twice.

---

## Getting started

**1. Install** (once)

```bash
npm install
```

**2. Run it**

```bash
npm run dev
```

Open **http://localhost:5173** and sign in.

**3. Connect the AI** (once, two minutes, free — all inside the app)

Go to **Settings**. It gives you a link, you click "Create API key" on Google's page, copy the code,
and paste it into the box. That's it — no files to edit, no restarting. The app checks the key
works before saving it, so you'll know immediately either way.

**4. Back up your data** (takes one second, do it often)

```bash
npm run backup
```

Puts everything in a dated zip inside your OneDrive folder, so a dead laptop costs you nothing.

---

## Using it

Just talk. It decides what's worth keeping.

> **You:** I bought a black Puma hoodie yesterday, about £45
> **Aura:** Noted. ✓ *Remembered: Black Puma hoodie*

> **You:** I'm 178cm and usually a medium
> **Aura:** Got it. ✓ *Remembered: 178cm, medium on top*

> **You:** *(three weeks later)* what should I wear to a casual dinner?
> **Aura:** The black Puma hoodie is too casual for that — your navy overcoat over…

Every time it saves something you get a small green receipt under the reply. Click it to see, edit
or delete that memory. Nothing is stored silently.

**Photos** — tap the image button and send a picture of anything. It identifies it and remembers it.

**Memories page** — everything it knows, searchable, editable, and exportable as a file you own.

---

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Start it (the normal one) |
| `npm run backup` | Zip everything into your OneDrive folder |
| `npm test` | Run the test suite — 43 tests |
| `npm run typecheck` | Check the TypeScript |
| `npm run build` | Build for deployment |
| `npm start` | Run the built version as one process |

---

## Using it on your phone / any device

Right now it runs on your laptop. To make it a real website you sign into from anywhere, with your
memories stored in the cloud, follow **[DEPLOY.md](DEPLOY.md)**.

It uses two free services (Turso for the database, Render for the website), neither of which asks
for a card. About 30 minutes, written step by step with no assumed knowledge.

Your data lives in the cloud database, separate from the website itself — so the site can be
deleted, moved or rebuilt without touching your memories.

## How it works

```
src/        React + Vite + Tailwind   — chat, memories, settings
server/     Node 24, TypeScript       — the API and the AI agent
shared/     colour naming for photos
data/       local database + photos   (gitignored — this is your data)
```

**One table holds everything it remembers.** A hoodie, "I'm 178cm", and "I prefer olive" are all
rows in `memories`, differing only by a `kind` column. No wardrobe schema, no forty-column item
form. That's deliberate — the product is recall, not inventory.

**The AI writes to the database itself.** There's no code that parses your sentences. The model gets
four tools — `remember`, `update_memory`, `forget`, `search_memory` — and decides what's worth
keeping. `forget` archives rather than deletes; permanent deletion is a human action on the
Memories page.

**No vector database, no RAG.** Every memory goes into every prompt. A few hundred memories is a
few thousand tokens, and "send everything" cannot silently fail to retrieve something — which is
exactly the failure mode that makes ChatGPT's memory untrustworthy. If you ever pass ~800 memories
that changes, and not before.

**Contradictions get reconciled.** "I don't wear blue anymore" updates the old preference instead of
sitting next to it, so the memory doesn't rot into a pile of stale beliefs.

**It can't invent clothes.** When it names something you own it cites the real memory id, which the
interface turns into a link. If an id doesn't exist, it never reaches you.

---

## Cost

| | |
|---|---|
| Gemini (the AI) | **£0** — free tier, no card |
| Turso (cloud database) | **£0** — 9 GB free, no card |
| Render (the website) | **£0** — free tier, no card |

---

## About the free AI allowance

Google's free Gemini tier has two caps: a few requests per minute, and a daily total. One message
costs one or two requests (one to decide what to remember, one to reply), so heavy back-and-forth
gets through it faster than you'd expect.

If you hit either, the app tells you plainly which one it was and that **there is nothing to pay** —
per-minute clears in a minute, daily resets after 24 hours. Nothing you've told it is ever lost.

If the daily cap turns out to be too tight for how you use it, you have two options that cost
nothing to try: switch model by adding `GEMINI_MODEL=gemini-2.0-flash` to `.env`, or paste an
Anthropic key in Settings instead (about £1–3/month, and better at the nuanced style questions).

---

## Things worth knowing

- **Password reset emails aren't wired up.** No mail provider is configured, so in development the
  reset link is shown on screen. Adding Resend or Gmail SMTP is a small change in
  `server/modules/auth.routes.ts`.
- **Photos on the free Render plan don't survive a restart.** Everything you type is safe in the
  cloud database; only uploaded images are affected, because the free plan has no permanent disk.
  Moving photos into the database is a small change if you want it.
- **Claude instead of Gemini:** paste an Anthropic key in Settings instead. Better at nuanced style
  reasoning, roughly £1–3/month. Gemini is the free default and is good enough.
- **Backups run themselves.** The app makes one a day into `OneDrive\Aura Backups`, and you can
  press *Download a backup* in Settings any time.
