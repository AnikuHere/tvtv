# CGC GitHub Actions TV

Static web player backed by a 60-minute GitHub Actions token refresher.
No VPS, no local server, and no tunneling required.

## Setup
1. Push this folder to a GitHub repository.
2. Go to **Settings -> Secrets and variables -> Actions** and add:
   - `CGC_CERT`: full contents of `~/.config/cgc-tv/cgc_cert.pem`
   - `CGC_KEY`: full contents of `~/.config/cgc-tv/cgc_key.pem`
3. Run the **Refresh CGC Playlist** workflow once manually from the **Actions** tab.
4. Enable **GitHub Pages** (or connect the repo to **Cloudflare Pages**) serving the repository root.
5. Open `index.html`. It polls `./channels.json` every 60 seconds and hot-swaps the active `.m3u8` stream URL in place whenever Actions publishes fresh tokens—no page refresh needed.
