# Deploying Folio Chat to Cloudflare Workers (GitHub Auto-Deploy)

Folio Chat runs as a single Cloudflare Worker (`folio-chat`, configured in [`wrangler.jsonc`](./wrangler.jsonc)) serving both the React SPA and the `/api/*` backend backed by **D1** (SQLite + FTS5) and **R2** (media attachments).

---

## Option A: Automatic GitHub Deploys via Cloudflare Workers Builds (Recommended)

Every `git push` to `main` automatically builds and deploys the Worker, Web SPA, and D1 migrations.

### 1. One-Time Resource Creation (in Cloudflare Dashboard)
1. **D1 Database:** Go to **Storage & Databases → D1 SQL Database → Create** and name it **`folio-chat-db`**.
   - *(Optional: copy its Database ID into `wrangler.jsonc` if Cloudflare asks, or bind it in Worker Settings → Bindings as `DB`.)*
2. **R2 Bucket:** Go to **R2 Object Storage → Create bucket** and name it **`folio-chat-media`**.

### 2. Connect GitHub Repo (`abuhusainow/Folio-Chat`)
1. Go to **Workers & Pages → Create → Continue with GitHub** and select **`abuhusainow/Folio-Chat`**.
2. Set the build configuration:
   - **Build command:** `npm run build:cf`
   - **Deploy command:** `npx wrangler d1 migrations apply folio-chat-db --remote && npx wrangler deploy`
3. Under **Variables and Secrets** (in the Worker's Settings), add:
   - `FOLIO_API_TOKEN` *(Secret)* — generate a strong token (e.g. `openssl rand -hex 32`) used by the Chrome extension & web app to authenticate.
   - `GEMINI_API_KEY` *(Secret, optional)* — only needed if you want to chat directly in Standalone Web mode via `POST /api/chat`.
4. Click **Save and Deploy**.

Your live Worker + Web App URL will be:
`https://folio-chat.<your-subdomain>.workers.dev`

Verify it:
```bash
curl https://folio-chat.<your-subdomain>.workers.dev/api/health
```

---

## Testing Both Modes Right Away

### 1. Test in Chrome Extension (on `gemini.google.com`)
1. Build the extension locally (`npm run build` — outputs `dist/`).
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** (or **Reload** if already loaded), and select the `dist/` folder.
3. Open `https://gemini.google.com` and toggle Folio Chat (`Alt+F`).
4. In the sidebar footer, click **Cloud Sync**, enter:
   - **Worker URL:** `https://folio-chat.<your-subdomain>.workers.dev`
   - **API Token:** your `FOLIO_API_TOKEN`
5. Click **Verbinden** and then **Lokale Chats migrieren** to upload all existing local/Drive chats & attachments into D1 + R2.

### 2. Test as Standalone Web App
1. Open `https://folio-chat.<your-subdomain>.workers.dev` in any browser (desktop or mobile).
2. Click **Cloud Sync** in the sidebar footer, enter your `FOLIO_API_TOKEN` (leave Worker URL blank for same-origin), and click **Verbinden**.
3. All your chats, branches, highlights, notes, and R2 media from the Chrome extension appear immediately and stay in sync!

---

## Option B: Manual CLI Deploy / Local Dev

```bash
# Run full Cloudflare Worker + local D1 + local R2 dev server
npm run db:migrate:local
npm run dev:cf

# Manual production deploy
npm run db:migrate:remote
npm run deploy:cf
```

---

## Optional: Zero-Code Login with Cloudflare Access (Free up to 50 Users)

1. Go to **Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. Set the domain to your Worker URL (`folio-chat.<your-subdomain>.workers.dev`).
3. Add an **Allow** policy (e.g. your email / Google / GitHub login).
4. Cloudflare Access forwards `Cf-Access-Authenticated-User-Email` to the Worker, isolating D1 & R2 data per user automatically. Keep `FOLIO_API_TOKEN` configured so the Chrome extension can also sync via Bearer auth.
