#!/usr/bin/env python3
"""MiniMax image generation / image editing (China site, pay-as-you-go key).

Models:
  MiniMax-H3-Image            standard, text-to-image + image editing (~CNY 0.14 per 1K image)
  MiniMax-H3-Image-Highspeed  faster variant, same parameters
  image-01 / image-01-live    legacy models, text-to-image only, CNY 0.025 per image

Examples:
  python mmx_image.py "An orange cat napping on a sunny windowsill" -o out.png
  python mmx_image.py "Cyberpunk city at night" -o out.png --ratio 16:9 --area 2K -n 3
  python mmx_image.py "Replace the cat in Picture 1 with the dog in Picture 2" -o out.png \
      --image cat.jpg --image dog.png
  python mmx_image.py "Minimal poster" -o out.png --model image-01 --ratio 9:16

Environment:
  MINIMAX_API_KEY   pay-as-you-go key (sk-api-...)
  MINIMAX_API_BASE  defaults to https://api.minimax.cn (global site: https://api.minimax.io)
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import mmx_common as mc

H3_MODELS = ("MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed")
LEGACY_MODELS = ("image-01", "image-01-live")
LEGACY_RATIOS = ("1:1", "16:9", "4:3", "3:2", "2:3", "3:4", "9:16", "21:9")


def _fmt_from_path(path: str) -> str:
    ext = Path(path).suffix.lower()
    return {".png": "png", ".webp": "webp"}.get(ext, "jpeg")


def build_h3_payload(args) -> tuple[str, dict]:
    payload: dict = {
        "model": args.model,
        "prompt": args.prompt,
        "n": args.count,
        "response_format": "b64_json" if args.base64 else "url",
        "output_format": args.format or _fmt_from_path(args.output),
    }
    if args.watermark:
        payload["aigc_watermark"] = True
    if args.no_enhance:
        payload["disable_prompt_enhanced"] = True

    if args.size:
        payload["size"] = args.size
    else:
        if args.ratio:
            payload["aspect_ratio"] = args.ratio
        payload["area"] = args.area or "1K"  # default to 1K to keep costs low

    refs = args.image or []
    if refs:
        payload["images"] = [{"image_url": mc.resolve_media(r)} for r in refs]
        return "/v1/images/edits", payload
    return "/v1/images/generations", payload


def build_legacy_payload(args) -> tuple[str, dict]:
    payload: dict = {
        "model": args.model,
        "prompt": args.prompt,
        "n": args.count,
        "aspect_ratio": args.ratio or "1:1",
        "response_format": "base64" if args.base64 else "url",
        "prompt_optimizer": not args.no_enhance,
    }
    if args.seed is not None:
        payload["seed"] = args.seed
    if args.watermark:
        payload["aigc_watermark"] = True
    if args.size:
        w, h = args.size.lower().split("x")
        payload.pop("aspect_ratio")
        payload["width"], payload["height"] = int(w), int(h)
    return "/v1/image_generation", payload


def save_items(items: list, args) -> tuple[list[str], list[str]]:
    saved, failed = [], []
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            failed.append(f"#{i}: unexpected response item {item!r}")
            continue
        dest = args.output if len(items) == 1 else mc.numbered_path(args.output, i)
        err = item.get("error")
        if err:
            failed.append(f"#{i}: {err.get('message') or err} (code {err.get('code')})")
            continue
        if args.base64:
            raw = item.get("b64_json") or item.get("image_base64")
            size = mc.write_base64(raw, dest)
        else:
            url = item.get("url") or item.get("image_url")
            size = mc.download(url, dest)
        dest = mc.fix_extension(dest)
        saved.append(f"{dest} ({mc.human(size)})")
    return saved, failed


def main() -> int:
    p = argparse.ArgumentParser(
        description="MiniMax image generation / editing (China site, pay-as-you-go)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("prompt", help="image description (H3: up to 32000 chars; image-01: up to 1500)")
    p.add_argument("-o", "--output", required=True,
                   help="output file, e.g. out.png (multiple images become out-0.png, out-1.png, ...)")
    p.add_argument("--model", default="MiniMax-H3-Image", choices=H3_MODELS + LEGACY_MODELS)
    p.add_argument("--ratio", default=None, help="aspect ratio: 16:9 / 9:16 / 1:1 / adaptive")
    p.add_argument("--area", default=None, choices=["1K", "2K", "4K"], help="area tier (default: 1K)")
    p.add_argument("--size", default=None, help="exact WxH, e.g. 2720x1536 (cannot combine with ratio/area)")
    p.add_argument("-n", "--count", type=int, default=1, help="number of images: H3 1-10, image-01 1-9")
    p.add_argument("--image", action="append", metavar="REF",
                   help="reference image (local path / URL / mm_file://, repeatable 1-16), H3 editing only")
    p.add_argument("--format", default=None, choices=["png", "jpeg", "webp"],
                   help="output format (default: inferred from -o)")
    p.add_argument("--no-enhance", action="store_true",
                   help="disable prompt enhancement (more predictable, fewer tokens)")
    p.add_argument("--seed", type=int, default=None, help="random seed (image-01 only)")
    p.add_argument("--watermark", action="store_true", help="add a visible AIGC watermark")
    p.add_argument("--base64", action="store_true",
                   help="return b64_json instead of CDN URLs (private networks / no outbound fetch)")
    p.add_argument("--dry-run", action="store_true",
                   help="print the request body and estimate only (no key needed)")
    p.add_argument("--json", action="store_true", help="machine-readable output")
    args = p.parse_args()

    legacy = args.model in LEGACY_MODELS
    max_n = 9 if legacy else 10
    if not 1 <= args.count <= max_n:
        mc.die_usage(f"-n must be between 1 and {max_n} for {args.model}")
    if args.size and (args.ratio or args.area):
        mc.die_usage("--size cannot be combined with --ratio or --area")
    if legacy:
        if args.image:
            mc.die_usage(f"{args.model} is a legacy text-to-image endpoint and does not support --image; "
                         "use MiniMax-H3-Image for editing")
        if args.area or args.format:
            mc.die_usage(f"{args.model} does not support --area or --format")
        if args.ratio and args.ratio not in LEGACY_RATIOS:
            mc.die_usage(f"{args.model} --ratio supports only: {', '.join(LEGACY_RATIOS)}")
    else:
        if args.seed is not None:
            mc.die_usage("--seed is only supported by image-01")
        if args.image and len(args.image) > 16:
            mc.die_usage("--image accepts at most 16 reference images")
        if args.no_enhance and not args.size and not args.ratio:
            mc.die_usage("with prompt enhancement disabled you must pass --size or --ratio")
        if args.ratio == "adaptive" and args.no_enhance:
            mc.die_usage("--ratio cannot be 'adaptive' when prompt enhancement is disabled")

    path, payload = build_legacy_payload(args) if legacy else build_h3_payload(args)
    mc.ensure_dir(args.output)

    est = None
    if legacy:
        est = round(mc.IMAGE_FLAT_PRICE.get(args.model, 0) * args.count, 3)
    if args.dry_run:
        body = {"method": "POST", "url": mc.api_base() + path, "payload": payload}
        if est is not None:
            body["estimated_cny"] = est
        print(json.dumps(body, ensure_ascii=False, indent=2))
        return mc.EXIT_OK

    mc.log(f"POST {mc.api_base()}{path}  model={args.model} n={args.count}"
           + (f"  estimate CNY {est}" if est is not None else ""))
    data = mc.post_json(path, payload)

    raw = data.get("data")
    if isinstance(raw, list):
        items = raw  # H3-Image: data is an array of image objects
    elif isinstance(raw, dict):
        # image-01 / image-01-live: data is an object holding url/base64 arrays
        if raw.get("image_urls"):
            items = [{"url": u} for u in raw["image_urls"]]
        elif raw.get("image_base64"):
            items = [{"b64_json": b} for b in raw["image_base64"]]
        else:
            items = []
    else:
        items = []
    if not items and data.get("image_urls"):
        items = [{"url": u} for u in data["image_urls"]]
    if not items and data.get("image_base64"):
        items = [{"b64_json": b} for b in data["image_base64"]]
    if not items:
        raise mc.ApiError(f"no images in response: {json.dumps(data, ensure_ascii=False)[:400]}")

    saved, failed = save_items(items, args)
    for msg in failed:
        mc.log(f"WARN: image {msg} failed")
    usage = data.get("usage") or {"generated_images": len(saved)}
    cost = mc.estimate_image_cost_cny(args.model, usage)
    if cost is not None:
        mc.log(f"estimated cost CNY {cost}" + ("" if legacy else " (derived from token usage)"))

    if not saved:
        raise mc.ApiError("all images failed: " + "; ".join(failed),
                          422 if "1027" in " ".join(failed) else None)

    result = {
        "model": args.model,
        "files": saved,
        "failed": failed,
        "usage": usage,
        "estimated_cny": cost,
        "request_id": data.get("request_id") or data.get("id"),
    }
    mc.emit(result if args.json else "\n".join(saved), args.json)
    return mc.EXIT_OK


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except mc.ApiError as exc:
        mc.log(f"ERROR: {exc}" + (f" [request_id={exc.request_id}]" if exc.request_id else ""))
        raise SystemExit(exc.exit_code)
    except KeyboardInterrupt:
        raise SystemExit(130)
