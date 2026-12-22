# Afterdrive web app

Static page for GitHub Pages. It shows the dashboard, trips and day views from the encrypted copy the phone uploads.

## How the data stays private
- The phone gzips and encrypts every file (AES-256-GCM) with a random 256-bit key before upload.
- `data/index.bin` holds trips, fill-ups, prefs and per-trip scores. `data/t/<hmac>.bin` holds one trip's samples.
- The key leaves the phone only inside the setup QR (`https://<you>.github.io/<repo>/#k=...`). The part after `#` is never sent to any server.
- The page stores the key in IndexedDB as a non-extractable CryptoKey and removes it from the address bar.
- Map tiles come from tile.openstreetmap.org, the same as the Android app. No other third parties are used.

## One-time setup
1. Create a **public** repo, e.g. `afterdrive-web`. Upload everything in this `web/` folder to it, including `.nojekyll`.
2. Turn on Pages: repo → Settings → Pages → Deploy from a branch → `main` / root.
3. Create a fine-grained personal access token:
   - github.com → Settings → Developer settings → Fine-grained tokens.
   - Repository access: only that repo. Permissions: **Contents: Read and write**.
4. On the phone: Afterdrive → Settings → Web app. Enter `owner/afterdrive-web`, paste the token, then tap Save. The first sync runs straight away.
5. Tap **Set up a device** and scan the code with the other device's camera. On an iPhone, in Safari, use Share → Add to Home Screen.

After that the phone syncs every 30 minutes on Wi-Fi, but only when something changed. Use Settings → Web app → Sync now to sync immediately.

When you change this page later, pull first: the phone commits to the same branch.
