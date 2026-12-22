# Afterdrive web app

Static page for GitHub Pages. It shows the dashboard, trips and day views from the encrypted copy the phone uploads.

## How the data stays private
- The phone gzips and encrypts every file (AES-256-GCM) with a random 256-bit key before upload.
- `data/index.bin` holds trips, fill-ups, prefs and per-trip scores. `data/t/<hmac>.bin` holds one trip's samples.
- The key leaves the phone in two ways, both for setting up a device:
  - Inside the setup QR (`https://<you>.github.io/<repo>/#k=...`). The part after `#` is never sent to any server.
  - In `data/unlock.bin`, locked with the 16-character setup code the phone shows. The code is random (80 bits) and stretched with PBKDF2 (210,000 rounds of SHA-256), because the file is public and can be guessed at offline. The code itself is never uploaded.
- Treat the code and the QR like a password. They stay the same for as long as the app is installed. If one gets out, use "Delete everything" in the app and a new repo, because old files stay in a repo's history.
- The page stores the key in IndexedDB as a non-extractable CryptoKey and removes it from the address bar.
- Map tiles come from tile.openstreetmap.org, the same as the Android app. No other third parties are used.

## One-time setup
1. Create a **public** repo, e.g. `afterdrive-web`. Upload everything in this `web/` folder to it, including `.nojekyll`.
2. Turn on Pages: repo → Settings → Pages → Deploy from a branch → `main` / root.
3. On the phone: Afterdrive → Settings → Web app. Enter `owner/afterdrive-web`, then tap **Get a token**. GitHub opens with the form filled in. Under Repository access, choose **Only select repositories** and pick that repo. Create the token, copy it, go back and tap **Paste token**, then **Save**. The first sync runs straight away.
   - If the form isn't filled in, the only permission it needs is **Contents: Read and write**.
4. Tap **Set up a device**. On the computer or other phone, open the address it shows and type the code. If the device has a camera, you can scan the QR code instead. On an iPhone, in Safari, use Share → Add to Home Screen.

After that the phone syncs overnight, around 3 AM, if it's charging and on Wi-Fi. Change this under **Automatic sync**, or tap **Sync now** at any time.

When you change this page later, pull first: the phone commits to the same branch.
