# Aura — architecture

The design record. If you disagree with something, argue with this document; the code follows it.

---

## 1. Should this exist?

The honest answer, given how simple the brief is: **it's a closer call than it looks.** A Custom GPT
with memory enabled gets you maybe 75% of this for free, today, with no code.

Three things it can't do, and they're the three that matter:

1. **You can't verify it remembered.** ChatGPT's memory silently drops things. You find out months
   later when it's forgotten your height. There's no list to check.
2. **You can't query or export it.** "Show me everything black I own" isn't answerable, and the data
   isn't yours to take.
3. **It isn't durable.** Memory limits change, products get discontinued, accounts get lost.

The stated goal was *"the biggest problem I'm trying to solve is memory"* — which is precisely where
those products are weakest. So: build. But it's worth knowing the gap is 25%, not 90%.

---

## 2. The one non-negotiable consequence

The previous version of this app worked with **no API key** — a rules engine matched colours and
formality without any model.

This version cannot. Nothing rules-based parses *"I think I like olive green more now"*. Natural
extraction requires a real model, so an API key became a hard dependency.

It stays free because **Gemini 2.5 Flash has a genuine free tier**. Claude is better at the nuanced
style reasoning and costs $1–3/month; that's a one-line swap, not an architectural choice.

---

## 3. Memory design

### One table

```
memories: id · user_id · kind · title · body · attrs(JSON) · pinned · archived_at · source · timestamps
```

`kind` is one of `item | preference | body | lifestyle | goal | event | note`. A Puma hoodie, a
height, and a dislike of blue are all rows here.

`attrs` is deliberately schemaless JSON. The model decides what's worth structuring (`brand`,
`colour`, `size`), so a new sort of detail never needs a migration. The cost is that attributes are
inconsistent between rows — which is fine, because nothing joins on them.

**Rejected:** separate `items`, `preferences` and `profile` tables. That was the previous design and
it produced a forty-field form nobody wants to fill in. The schema shapes the product; keeping it to
one table is what forces the interface to stay a chat.

### The AI writes to the database

There's no sentence-parsing code. The model gets four tools and decides for itself:

| Tool | Purpose |
|---|---|
| `remember` | save a new durable fact |
| `update_memory` | revise an existing one (merges `attrs`) |
| `forget` | **archive**, not delete |
| `search_memory` | keyword lookup, mostly for archived rows |

`forget` archives on purpose. Handing a model an irreversible destructive action, in an app whose
entire promise is "it never forgets", would be reckless. Permanent deletion is a human action on the
Memories page.

Tool errors are returned to the model as data rather than thrown, so a malformed argument becomes
something it corrects on the next step instead of a failed request.

### Retrieval: there isn't any

Every memory goes into every prompt.

A few hundred memories is a few thousand tokens. Retrieval would add infrastructure, and its failure
mode — silently not finding the right memory — is *exactly the problem this app exists to solve*.
Sending everything cannot fail that way.

**Rejected:** vector database, embeddings, RAG. Reconsider past roughly 800 memories, which for one
person's wardrobe is years away. Then the fix is filtering by `kind`, still not embeddings.

### Contradictions

Append-only memory rots. "I don't wear blue anymore" must *revise* the old preference, not sit
beside it. The system prompt instructs reconciliation and `update_memory`/`forget` are the mechanism.
This is the thing most likely to degrade over months, and the thing to watch.

### Trust

If memory is the product, you have to see it working. Every extraction shows as a green receipt
under the reply — *"✓ Remembered: Black Puma hoodie"* — clickable through to the real row. Without
that you're back to hoping, which is the ChatGPT problem again.

---

## 4. Stack

| Layer | Choice | Why |
|---|---|---|
| Frontend | React + Vite + Tailwind | Already there, no framework lock-in |
| Backend | Node 24, **zero runtime dependencies** | Node ships SQLite, crypto and TypeScript execution. No compile step, no native modules, nothing that breaks on another machine |
| Database | SQLite, one file | Backup is copying a folder. Portable SQL, so Postgres later is a driver swap |
| Auth | scrypt + DB-backed sessions | `node:crypto` gives scrypt free. Server sessions mean logout genuinely works |
| Images | Resized in the **browser** | No `sharp`, no native build, smaller uploads, colour naming for free |
| AI | Gemini / Claude / OpenAI behind one interface | Free by default, swappable by one env var |

Multi-tenant from the first row: every table carries `user_id` and every query filters on it, so
opening this to other people is a deployment decision rather than a rewrite.

---

## 5. What was deleted

Roughly 5,000 lines from the previous wardrobe-manager version: the outfit scoring engine, occasion
presets, the essentials/gap matrix, the offline stylist, wear logging, saved outfits, style
snapshots, the insights and outfits pages, and the 25-field item form.

The reasoning: **the deterministic engine only existed because there was no API key.** Once a real
model has the whole wardrobe in context, it does that reasoning better. Keeping both would be
exactly the over-engineering the brief warned against.

Kept and reused: auth, sessions, the database layer, photo upload with browser-side processing,
colour naming, the id-grounding check, and the provider abstraction.

---

## 6. Risks

| Risk | Mitigation |
|---|---|
| It remembers junk, or too much | Prompt is explicit about what not to save; every save is visible and one click from deletion |
| Stale contradictory memories accumulate | `update_memory`/`forget` plus explicit reconciliation instructions. Watch this one |
| It invents clothes you don't own | Recommendations cite real memory ids; unknown ids are stripped before display |
| Free tier rate limits | Falls back to a clear error, not a crash. Claude is one env var away |
| Model provider outage | Errors surface plainly; nothing is lost, since memory lives in your database |
| Losing the data | It's one folder. `cp -r data/`, and the pre-migration backup is kept automatically |

---

## 7. Where it goes next

Ordered by value, not effort:

1. **Proactive questions** — it asks you the occasional good question rather than only answering.
2. **A rolling style-identity memory** the model rewrites as it learns you, pinned into every prompt.
3. **Deploy** so the phone works without your PC on.
4. **Reset emails** via Resend.
5. **Nightly consolidation** — a job that merges duplicate memories and flags contradictions.
   Becomes worthwhile around a few hundred memories.
