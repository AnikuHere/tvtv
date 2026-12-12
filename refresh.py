#!/usr/bin/env python3
import datetime
import json
import os
import re
import requests
import urllib3

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

CERT_PATH = "/tmp/cgc_cert.pem"
KEY_PATH = "/tmp/cgc_key.pem"

with open(CERT_PATH, "w", encoding="utf-8") as f:
    f.write(os.environ["CGC_CERT"])
with open(KEY_PATH, "w", encoding="utf-8") as f:
    f.write(os.environ["CGC_KEY"])

BASE = "https://80.77.52.99"
HEADERS = {"Host": "mw.iptv"}
os.makedirs("icons", exist_ok=True)


def slugify(name: str) -> str:
    s = name.strip().lower()
    s = re.sub(r"[\s–—_]+", "-", s)
    s = re.sub(r"[^\w\-]+", "", s, flags=re.UNICODE)
    return s.strip("-") or "channel"


def mw_get(path: str):
    return requests.get(
        f"{BASE}{path}",
        headers=HEADERS,
        cert=(CERT_PATH, KEY_PATH),
        verify=False,
        timeout=20,
    )


def resolve_url(mcc):
    for ep in (
        f"/android/rpc/get-tv-contents?type=all&mode=internet&options=1&mcc={mcc}",
        f"/android/rpc/get-tv-contents?type=all&mode=internet&options=0&mcc={mcc}",
    ):
        try:
            r = mw_get(ep)
            if r.ok:
                m = re.search(r"https?://[^\s\"']+\.m3u8[^\s\"']*", r.text)
                if m:
                    return m.group(0).replace("\\/", "/")
        except Exception:
            pass
    return ""


def download_icon(mcc, logo_url: str) -> str:
    if not logo_url:
        return ""
    local_path = f"icons/{mcc}.png"
    if os.path.exists(local_path) and os.path.getsize(local_path) > 0:
        return local_path
    try:
        r = mw_get(logo_url)
        if r.ok and r.content:
            with open(local_path, "wb") as f:
                f.write(r.content)
            return local_path
    except Exception:
        pass
    return ""


data = mw_get("/android/rpc/get-tv-contents?type=all&mode=internet&options=0").json()
channels = []
m3u_lines = ["#EXTM3U"]

for ch in data.get("channels", []):
    mcc = ch.get("media_content_code")
    name = ch.get("name", f"Channel {ch.get('number', '')}")
    stream_url = ch.get("url") or ch.get("stream_url") or ch.get("hls_url") or resolve_url(mcc)
    if not stream_url:
        continue
    logo = download_icon(mcc, ch.get("logo_url", ""))
    channels.append({
        "number": ch.get("number"),
        "name": name,
        "slug": slugify(name),
        "media_content_code": mcc,
        "media_groups": ch.get("media_groups", ""),
        "logo": logo,
        "stream_url": stream_url,
    })
    m3u_lines.append(f'#EXTINF:-1 tvg-id="{mcc}",{name}')
    m3u_lines.append(stream_url)

now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
with open("channels.json", "w", encoding="utf-8") as f:
    json.dump({"updated_at": now_iso, "channels": channels}, f, ensure_ascii=False, indent=2)

with open("playlist.m3u", "w", encoding="utf-8") as f:
    f.write("\n".join(m3u_lines) + "\n")

print(f"Updated {len(channels)} channels at {now_iso}.")
