# Run the scan worker on your Mac

The website stays on Vercel. The Mac processes the photos and stores job files
under `.scan-worker/jobs`. Keep the Mac awake and online while using scans.
The Cloudflare quick tunnel gets a new address each time the worker starts.
The startup command can update the production Vercel settings and redeploy.

## Setup

Install Python 3 and Homebrew's `libusb` if needed. From the repository root:

```sh
brew install libusb
python3 -m venv lab/furniture_cad/.scan-venv
lab/furniture_cad/.scan-venv/bin/python -m pip install -e 'lab/furniture_cad[scan,worker]' qrcode
mkdir -p .scan-worker/vercel
chmod 700 .scan-worker
cd .scan-worker/vercel
npx --yes vercel@69.10.0 link --yes --project image-to-cad --scope fishejons-projects
cd ../..
```

Place the official `cloudflared` executable at `.scan-worker/cloudflared`.
The script expects the existing Vercel project link and CLI sign-in.

```sh
lab/furniture_cad/.scan-venv/bin/python scripts/mac-scan-worker.py --configure-vercel --redeploy
```

Open `.scan-worker/connect-phone.html` on the Mac and scan the QR code with
your phone. It opens the production website and saves a private access key in
that browser. Keep the QR code private. Use the same browser for your saved scan.
Keep the command running during processing. Press Control+C to stop it.

If a scan was captured at `http://localhost:8765/index.html`, run
`node scripts/serve-mac-scan.js` from the repository root and reopen that
same address in the original browser. The local page uses the same scan
storage and connects to the worker on the Mac.

To move a saved scan between browsers or addresses, choose **Save photos to
Files** on its review screen, then **Scans → Restore scan ZIP** in the destination
browser. The archive includes the scale and capture phases.

The worker requires a separate bearer token. Vercel requires the browser access
key before it relays requests. Both are generated locally and stored in the
private, ignored `.scan-worker` directory. The existing local `.env` API key,
when present, is available to the design worker. The tunnel is intended for
personal use and may stop if Cloudflare or the Mac goes offline.
