#!/usr/bin/env python3
"""Shared helpers for the MiniMax media scripts (China site, pay-as-you-go API key).

Design assumptions:
- Uses an ordinary Open Platform API key (`sk-api-...`, billed against account
  balance). No M Plan / Token Plan subscription required.
- China site base URL defaults to https://api.minimax.cn (override with
  MINIMAX_API_BASE for the global site).
- Standard library only (urllib), so no pip install is needed. Python 3.9+.
- stdout carries results only; logs/progress go to stderr so agents and pipes
  can consume the output safely.
"""

from __future__ import annotations

import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_API_BASE = "https://api.minimax.cn"  # paths already include /v1; global site is https://api.minimax.io
DEFAULT_TIMEOUT = 600  # the image endpoint can take up to 600s server-side
USER_AGENT = "minimax-media-skill/1.0 (+python-urllib)"

MAX_INLINE_BYTES = 30 * 1024 * 1024  # 30MB limit per inline image/video/audio asset

EXIT_OK = 0
EXIT_GENERIC = 1
EXIT_USAGE = 2
EXIT_AUTH = 3
EXIT_BALANCE = 4
EXIT_CONTENT = 5
EXIT_RATE_LIMIT = 6


class ApiError(RuntimeError):
    """An error returned by the MiniMax API (OpenAI-style body or legacy base_resp)."""

    def __init__(self, message: str, status: int | None = None, request_id: str | None = None):
        super().__init__(message)
        self.status = status
        self.request_id = request_id

    @property
    def exit_code(self) -> int:
        return {
            401: EXIT_AUTH,
            402: EXIT_BALANCE,
            422: EXIT_CONTENT,
            429: EXIT_RATE_LIMIT,
        }.get(self.status or 0, EXIT_GENERIC)


# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #
def api_base() -> str:
    base = (os.environ.get("MINIMAX_API_BASE") or DEFAULT_API_BASE).rstrip("/")
    # Accept a base that already ends in /v1 (paths below include /v1) so users
    # never end up hitting /v1/v1.
    return base[:-3] if base.endswith("/v1") else base


def api_key() -> str:
    key = os.environ.get("MINIMAX_API_KEY", "").strip()
    if not key:
        raise SystemExit(
            "ERROR: MINIMAX_API_KEY is not set\n"
            "  China site keys: https://platform.minimax.cn/user-center/basic-information/interface-key\n"
            '  export MINIMAX_API_KEY="sk-api-..."'
        )
    if key.startswith("sk-cp-"):
        log("WARN: this looks like an M Plan subscription key (sk-cp-). "
            "These scripts are built for pay-as-you-go keys (sk-api-).")
    return key


def headers(with_body: bool = True) -> dict[str, str]:
    h = {
        "Authorization": f"Bearer {api_key()}",
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    }
    if with_body:
        h["Content-Type"] = "application/json"
    return h


# --------------------------------------------------------------------------- #
# Output helpers
# --------------------------------------------------------------------------- #
def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def emit(payload, as_json: bool) -> None:
    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    elif isinstance(payload, str):
        print(payload)
    else:
        print(json.dumps(payload, ensure_ascii=False))


def die_usage(msg: str) -> None:
    log(f"ERROR: {msg}")
    raise SystemExit(EXIT_USAGE)


# --------------------------------------------------------------------------- #
# HTTP (standard library)
# --------------------------------------------------------------------------- #
def _raw_request(
    method: str,
    url: str,
    *,
    payload: dict | None = None,
    params: dict | None = None,
    timeout: int = DEFAULT_TIMEOUT,
) -> tuple[int, bytes]:
    if params:
        url = f"{url}?{urllib.parse.urlencode(params)}"
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=body, method=method, headers=headers(with_body=body is not None))
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()
    except urllib.error.URLError as exc:
        raise ApiError(f"network error: {exc.reason}") from None
    except TimeoutError:
        raise ApiError(f"request timed out after {timeout}s: {url}") from None


def _extract_error(data: dict) -> tuple[str | None, int | None, str | None]:
    msg = None
    status = None
    err = data.get("error")
    if isinstance(err, dict):
        msg = err.get("message")
        http_code = err.get("http_code")
        status = int(http_code) if str(http_code or "").isdigit() else None
    elif isinstance(err, str):
        msg = err
    base = data.get("base_resp")
    if isinstance(base, dict) and base.get("status_code") not in (0, None):
        msg = base.get("status_msg") or msg
        status = status or 400
    req_id = data.get("request_id")
    return msg, status, req_id


def _parse(status: int, raw: bytes) -> dict:
    try:
        data = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        snippet = raw[:500].decode("utf-8", "replace")
        raise ApiError(f"HTTP {status}: {snippet}", status) from None

    msg, err_status, req_id = _extract_error(data if isinstance(data, dict) else {})
    if not 200 <= status < 300:
        raise ApiError(f"{msg or f'HTTP {status}'} (HTTP {status})", err_status or status, req_id)
    if msg:
        raise ApiError(msg, err_status, req_id)
    return data


def request(
    method: str,
    path: str,
    *,
    payload: dict | None = None,
    params: dict | None = None,
    timeout: int = DEFAULT_TIMEOUT,
) -> dict:
    status, raw = _raw_request(
        method, f"{api_base()}{path}", payload=payload, params=params, timeout=timeout
    )
    return _parse(status, raw)


def post_json(path: str, payload: dict, timeout: int = DEFAULT_TIMEOUT) -> dict:
    return request("POST", path, payload=payload, timeout=timeout)


def get_json(path: str, params: dict | None = None, timeout: int = 60) -> dict:
    return request("GET", path, params=params, timeout=timeout)


# --------------------------------------------------------------------------- #
# Files
# --------------------------------------------------------------------------- #
def ensure_dir(path: str) -> None:
    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)


def download(url: str, dest: str, timeout: int = 600) -> int:
    ensure_dir(dest)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if not 200 <= resp.status < 300:
                raise ApiError(f"download failed with HTTP {resp.status}", resp.status)
            total = 0
            with open(dest, "wb") as fh:
                while True:
                    chunk = resp.read(1 << 20)
                    if not chunk:
                        break
                    fh.write(chunk)
                    total += len(chunk)
            return total
    except urllib.error.HTTPError as exc:
        raise ApiError(f"download failed with HTTP {exc.code}: {url[:120]}", exc.code) from None
    except urllib.error.URLError as exc:
        raise ApiError(f"download failed: {exc.reason}") from None


def _sniff_mime(raw: bytes, path: str) -> str:
    if raw.startswith(b"\xff\xd8"):
        return "image/jpeg"
    if raw.startswith(b"\x89PNG"):
        return "image/png"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    if raw[4:8] == b"ftyp":
        return "video/mp4"
    if raw[:3] == b"ID3" or raw[:2] in (b"\xff\xfb", b"\xff\xf3"):
        return "audio/mpeg"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WAVE":
        return "audio/wav"
    ext = Path(path).suffix.lower()
    return {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".mp4": "video/mp4",
        ".mov": "video/quicktime",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
    }.get(ext, "application/octet-stream")


def to_data_uri(path: str) -> str:
    p = Path(path)
    if not p.is_file():
        die_usage(f"file not found: {path}")
    size = p.stat().st_size
    if size > MAX_INLINE_BYTES:
        die_usage(
            f"{path} is {size / 1024 / 1024:.1f}MB, over the 30MB inline limit; "
            "use a public URL or an uploaded platform file (mm_file://<file_id>) instead"
        )
    raw = p.read_bytes()
    return f"data:{_sniff_mime(raw, path)};base64,{base64.b64encode(raw).decode()}"


def resolve_media(ref: str) -> str:
    """Local file -> data URI; URLs, data URIs and mm_file:// pass through."""
    if ref.startswith(("http://", "https://", "data:", "mm_file://")):
        return ref
    return to_data_uri(ref)


def write_base64(b64: str, dest: str) -> int:
    raw = base64.b64decode(b64)
    ensure_dir(dest)
    Path(dest).write_bytes(raw)
    return len(raw)


def numbered_path(dest: str, index: int) -> str:
    """out.png + 0 -> out-0.png"""
    p = Path(dest)
    return str(p.with_name(f"{p.stem}-{index}{p.suffix}"))


_EXT_FOR_MIME = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "video/mp4": ".mp4",
}


def fix_extension(path: str) -> str:
    """Rename a file whose extension disagrees with its actual bytes.

    image-01 always returns JPEG no matter what, and H3-Image honours
    output_format, so the suffix the caller asked for can be wrong.
    """
    with open(path, "rb") as fh:
        head = fh.read(16)
    want = _EXT_FOR_MIME.get(_sniff_mime(head, path))
    if not want:
        return path
    p = Path(path)
    if p.suffix.lower() in (want, ".jpeg" if want == ".jpg" else want):
        return path
    actual = p.with_suffix(want)
    p.replace(actual)
    return str(actual)


def human(n: int) -> str:
    if n >= 1024 * 1024:
        return f"{n / 1024 / 1024:.1f}MB"
    if n >= 1024:
        return f"{n / 1024:.1f}KB"
    return f"{n}B"


# --------------------------------------------------------------------------- #
# Pricing (CNY, official pay-as-you-go list prices; MiniMax may change them,
# always confirm on the pricing page before relying on these numbers)
# --------------------------------------------------------------------------- #
# CNY per output second
VIDEO_PRICE_PER_SEC = {
    ("MiniMax-H3", "2K"): 0.80,
    ("MiniMax-H3", "768P"): 0.50,
    ("MiniMax-H3-Highspeed", "768P"): 0.40,
    ("MiniMax-H3-Highspeed", "480P"): 0.26,
    ("MiniMax-H3-Lite", "768P"): 0.26,
    ("MiniMax-H3-Lite", "480P"): 0.16,
    ("MiniMax-H3-Max", "768P"): 0.50,
    ("MiniMax-H3-Max", "480P"): 0.33,
}

# CNY per image beyond the free allowance
VIDEO_IMAGE_PRICE = {
    "MiniMax-H3": 0.20,
    "MiniMax-H3-Highspeed": 0.20,
    "MiniMax-H3-Lite": 0.13,
    "MiniMax-H3-Max": 0.50,
}
VIDEO_FREE_IMAGES = {
    "MiniMax-H3": 5,
    "MiniMax-H3-Highspeed": 5,
    "MiniMax-H3-Lite": 5,
    "MiniMax-H3-Max": 2,
}

# CNY per whole video (legacy V1 models)
VIDEO_V1_PRICE = {
    ("MiniMax-Hailuo-2.3", "768P", 6): 2.00,
    ("MiniMax-Hailuo-2.3", "768P", 10): 4.00,
    ("MiniMax-Hailuo-2.3", "1080P", 6): 3.50,
    ("MiniMax-Hailuo-02", "768P", 6): 2.00,
    ("MiniMax-Hailuo-02", "768P", 10): 4.00,
    ("MiniMax-Hailuo-02", "1080P", 6): 3.50,
    ("MiniMax-Hailuo-02", "512P", 6): 0.60,
    ("MiniMax-Hailuo-02", "512P", 10): 1.00,
    ("MiniMax-Hailuo-2.3-Fast", "768P", 6): 1.35,
    ("MiniMax-Hailuo-2.3-Fast", "768P", 10): 2.25,
    ("MiniMax-Hailuo-2.3-Fast", "1080P", 6): 2.31,
}

# CNY per million tokens (H3-Image is token-billed)
IMAGE_TOKEN_PRICE = {
    "MiniMax-H3-Image": {"input": 15.0, "output": 25.0},
    "MiniMax-H3-Image-Highspeed": {"input": 15.0, "output": 50.0},
}
IMAGE_FLAT_PRICE = {"image-01": 0.025, "image-01-live": 0.025}  # CNY per image

# CNY per 10,000 billed characters (sync and async share these prices)
TTS_PRICE_PER_10K_CHARS = {
    "speech-2.8-hd": 3.50,
    "speech-2.8-turbo": 2.00,
    "speech-2.6-hd": 3.50,
    "speech-2.6-turbo": 2.00,
    "speech-02-hd": 3.50,
    "speech-02-turbo": 2.00,
    "speech-01-hd": 3.50,
    "speech-01-turbo": 2.00,
}


def billable_char_count(text: str) -> int:
    """Billing units: one Chinese character counts as 2, everything else as 1."""
    return sum(2 if "\u3400" <= ch <= "\u9fff" else 1 for ch in text)


def estimate_tts_cost_cny(model: str, billable_chars: int | None) -> float | None:
    price = TTS_PRICE_PER_10K_CHARS.get(model)
    if price is None or billable_chars is None:
        return None
    return round(billable_chars / 10000 * price, 4)


def estimate_video_cost_cny(
    model: str, resolution: str, duration: int, image_count: int = 0, video_seconds: int = 0
) -> float | None:
    per_sec = VIDEO_PRICE_PER_SEC.get((model, resolution))
    if per_sec is not None:
        cost = per_sec * (duration + video_seconds)
        free = VIDEO_FREE_IMAGES.get(model, 5)
        cost += max(0, image_count - free) * VIDEO_IMAGE_PRICE.get(model, 0.0)
        return round(cost, 2)
    flat = VIDEO_V1_PRICE.get((model, resolution, duration))
    return round(flat, 2) if flat is not None else None


def estimate_image_cost_cny(model: str, usage: dict | None) -> float | None:
    if model in IMAGE_FLAT_PRICE:
        n = (usage or {}).get("generated_images") or 1
        return round(IMAGE_FLAT_PRICE[model] * n, 3)
    rates = IMAGE_TOKEN_PRICE.get(model)
    if not rates or not usage:
        return None
    return round(
        usage.get("input_tokens", 0) / 1e6 * rates["input"]
        + usage.get("output_tokens", 0) / 1e6 * rates["output"],
        3,
    )
