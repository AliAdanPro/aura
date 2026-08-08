# Putting Aura online

The goal: a normal website you sign into from your phone, your laptop, or anything else — with your
memories stored in the cloud so nothing is ever tied to one computer.

**Total cost: £0.** Neither service below asks for a card.

You'll do this once. It takes about 30 minutes. Follow it in order.

---

## What we're setting up

Two free services, because they do different jobs:

| | What it does | Free tier |
|---|---|---|
| **Turso** | Stores your memories in the cloud | 9 GB — you will never fill this |
| **Render** | Runs the website itself | 750 hours/month |

Your data lives in Turso. Even if the website is deleted, rebuilt, or moved, your memories are
untouched — that's the whole point of splitting them up.

---

## Part 1 — Your cloud database (10 minutes)

**1.** Go to **https://turso.tech** and click **Sign up**. Use your GitHub or Google account —
there's no card and no payment page.

**2.** Once you're in, click **Create Database** (or **+ New**). Give it the name:

```
aura
```

Pick whichever location is nearest to you. Click create.

**3.** You'll land on the database page. You need **two** things from it. Copy each into Notepad as
you go — you'll need them in Part 2 and they're easy to lose.

- **The database URL.** Look for something starting with `libsql://`. It'll look like
  `libsql://aura-yourname.turso.io`. There's usually a copy button.
- **A token.** Find the button that says **Create Token** (sometimes under a "Connect" or "Tokens"
  tab). Click it, choose the longest expiry offered, and copy the very long code it gives you.
> ⚠️ The token is only shown **once**. If you close the page without copying it, just create
> another one — no harm done.


> 🔒 **Do not paste your URL or token into this file.** It gets uploaded to GitHub in Part 2.
> Keep them in Notepad instead, and type them straight into Render in Part 3.

You should now have two things saved in Notepad (**not** in this file):

```
libsql://aura-something.turso.io
eyJhbGciOi... (a very long code)
```

---

## Part 2 — Put your code online (5 minutes)

Render needs to read your code from GitHub.

**1.** Go to **https://github.com** and sign up (free) if you don't have an account.

**2.** Download **GitHub Desktop** from https://desktop.github.com — it avoids any command line.

**3.** Open GitHub Desktop, sign in, then choose **File → Add local repository**, and select:

```
C:\STUFF\random
```

If it says it isn't a repository, click **create a repository** in the message it shows.

**4.** At the bottom left, type `first version` in the summary box, then click
**Commit to main**.

**5.** Click **Publish repository** at the top. **Untick "Keep this code private"** only if you're
happy for it to be public — otherwise leave it ticked, private works fine.

> Your `.env` file, your database and your photos are all excluded automatically. Only the code goes
> up, never your personal data.

---

## Part 3 — Run the website (10 minutes)

**1.** Go to **https://render.com** and sign up with your GitHub account.

**2.** Click **New +** → **Web Service**.

**3.** Choose the `random` repository you just published. Click **Connect**.

**4.** Fill in the boxes:

| Box | What to put |
|---|---|
| Name | `aura` |
| Region | Nearest to you |
| Branch | `main` |
| Runtime | `Node` |
| Build Command | `npm install && npm run build` |
| Start Command | `npm start` |
| Instance Type | **Free** |

**5.** Scroll to **Environment Variables** and click **Add Environment Variable** four times:

| Key | Value |
|---|---|
| `TURSO_DATABASE_URL` | the `libsql://…` line from Part 1 |
| `TURSO_AUTH_TOKEN` | the long token from Part 1 |
| `NODE_ENV` | `production` |
| `AURA_SECRET` | any 40+ random characters you mash out — it just has to be long and random |

**6.** Click **Create Web Service** and wait. The first build takes about 5 minutes.

When it finishes you'll get a web address like `https://aura.onrender.com`.

**7.** Open that address on your phone. Sign up — it's a fresh database, so create your account
again. From then on, sign in from anything, anywhere.

---

## Two things to know

**It sleeps.** On Render's free plan the site nods off after 15 minutes of no use, and the next
visit takes about 50 seconds to wake up. After that it's instant. Slightly annoying; still free.
Upgrading to always-on is $7/month if it ever bothers you.

**Photos are the one exception.** Render's free plan has no permanent disk, so uploaded photos are
lost when the service restarts. Your memories, chats and everything you've *typed* are safe in
Turso — only the images are affected. If photos matter to you, tell me and I'll move them into the
database too.

---

## Keeping your data safe

You now have your memories in three places, which is a genuinely good position:

1. **Turso** — the live cloud copy
2. **Your laptop** — the local copy from `npm run dev`
3. **OneDrive** — the automatic dated backups in `OneDrive\Aura Backups`

Plus the **Download a backup** button in Settings, any time, on any device.

To take a backup of the *cloud* database, sign into the live site and press that button. It gives
you one file containing everything.
