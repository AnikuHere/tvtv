import json
import os
import tempfile
import urllib3
from datetime import datetime, timezone
from pathlib import Path

import requests

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

MW_HOST = "mw.iptv"
MW_IP = "80.77.52.99"
BASE_URL = f"https://{MW_HOST}/android/rpc"

CERT_ENV = os.environ.get("CGC_CERT_PEM")
KEY_ENV = os.environ.get("CGC_KEY_PEM")
DEFAULT_CERT_PATH = Path.home() / ".config" / "cgc-tv" / "cgc_cert.pem"
DEFAULT_KEY_PATH = Path.home() / ".config" / "cgc-tv" / "cgc_key.pem"

OUTPUT_DIR = Path(".")
CHANNELS_JSON = OUTPUT_DIR / "channels.json"
PLAYLIST_M3U = OUTPUT_DIR / "playlist.m3u"


def _write_temp_pem(content: str, suffix: str) -> str:
    tmp = tempfile.NamedTemporaryFile(mode="w", suffix=suffix, delete=False)
    tmp.write(content)
    tmp.close()
    return tmp.name


def get_cert_paths() -> tuple[str, str, list[str]]:
    temp_files: list[str] = []

    if CERT_ENV and KEY_ENV:
        cert_path = _write_temp_pem(CERT_ENV, ".pem")
        key_path = _write_temp_pem(KEY_ENV, ".pem")
        temp_files.extend([cert_path, key_path])
        return cert_path, key_path, temp_files

    return str(DEFAULT_CERT_PATH), str(DEFAULT_KEY_PATH), temp_files


def make_session(cert_path: str, key_path: str) -> requests.Session:
    session = requests.Session()
    session.cert = (cert_path, key_path)
    session.verify = False
    session.headers.update(
        {
            "Host": MW_HOST,
            "User-Agent": "Dalvik/2.1.0 (Linux; U; Android 11; waydroid_x86_64)",
        }
    )
    return session


def get_tv_contents(session: requests.Session) -> list[dict]:
    resp = session.get(
        f"https://{MW_IP}/android/rpc/get-tv-contents",
        params={"type": "all", "mode": "internet", "options": "0"},
        timeout=20,
    )
    resp.raise_for_status()
    data = resp.json()

    if isinstance(data, list):
        return data
    for key in ("contents", "items", "channels", "result", "data"):
        if isinstance(data.get(key), list):
            return data[key]
    return []


def resolve_url(session: requests.Session, mcc: int | str) -> str:
    try:
        resp = session.get(
            f"https://{MW_IP}/android/rpc/get-cdn-ticket",
            params={"media_content_code": mcc},
            timeout=10,
        )
        resp.raise_for_status()
        data = resp.json()
        return data.get("url", "")
    except Exception as exc:
        print(f"Failed to resolve mcc={mcc}: {exc}")
        return ""


def build_playlist(channels: list[dict]) -> str:
    lines = ["#EXTM3U"]
    for ch in channels:
        url = ch.get("url", "")
        if not url:
            continue
        name = ch.get("name", f"Channel {ch.get('media_content_code', '')}").strip()
        logo = ch.get("logo_url", "")
        number = ch.get("number", "")
        attrs = []
        if number != "":
            attrs.append(f'tvg-chno="{number}"')
        if logo:
            attrs.append(f'tvg-logo="{logo}"')
        attr_str = (" " + " ".join(attrs)) if attrs else ""
        lines.append(f"#EXTINF:-1{attr_str},{name}")
        lines.append(url)
    return "\n".join(lines) + "\n"


def main() -> None:
    cert_path, key_path, temp_files = get_cert_paths()
    try:
        session = make_session(cert_path, key_path)
        raw_channels = get_tv_contents(session)
        print(f"Fetched {len(raw_channels)} raw channels from get-tv-contents")

        channels: list[dict] = []
        for idx, item in enumerate(raw_channels, start=1):
            mcc = item.get("media_content_code") or item.get("code") or item.get("id")
            if not mcc:
                continue

            name = (
                item.get("name")
                or item.get("title")
                or item.get("caption")
                or f"Channel {mcc}"
            )
            number = item.get("number") or item.get("lcn") or idx
            logo = item.get("logo_url") or item.get("icon") or item.get("logo") or ""

            stream_url = resolve_url(session, mcc)
            channels.append(
                {
                    "number": number,
                    "media_content_code": mcc,
                    "name": name,
                    "logo_url": logo,
                    "url": stream_url,
                }
            )

        payload = {
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "count": len(channels),
            "channels": channels,
        }
        CHANNELS_JSON.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        PLAYLIST_M3U.write_text(build_playlist(channels), encoding="utf-8")

        live_count = sum(1 for c in channels if c["url"])
        print(
            f"Wrote {len(channels)} channels ({live_count} with live URLs) to "
            f"{CHANNELS_JSON} and {PLAYLIST_M3U}"
        )
    finally:
        for path in temp_files:
            try:
                os.remove(path)
            except OSError:
                pass


if __name__ == "__main__":
    main()
