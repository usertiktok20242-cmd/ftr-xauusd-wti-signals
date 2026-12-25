# FTR XAUUSD WTI Signals

Aplikasi signal forex teknik FTR (Fail To Return) untuk XAUUSD dan WTI: carta live OANDA, zon FTR non-repaint, sejarah 5 setup, winrate harian dan bulanan.

Boleh dipasang sebagai app (PWA) di Android Chrome ("Install app" / "Add to Home screen") dan iPhone Safari (Share > Add to Home Screen).

## Run Locally

**Prerequisites:** Node.js 22+

1. Install dependencies: `npm install --include=dev`
2. Run dev server: `npm run dev`
3. Tests: `npm test`

## Production (Render)

Blueprint: `render.yaml` (free web service).

- Build: `npm install --include=dev && npm run build`
- Start: `npm start` (runs `node server.js`)
- Health check: `/api/health`
- The server listens on `0.0.0.0` and the port from `PORT`.
- No API key is required. `GEMINI_API_KEY` is not used by this app.
