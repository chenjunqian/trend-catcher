#!/usr/bin/env python3
"""MiniMax video generation (China site, pay-as-you-go key).

Defaults to the H3 series (V2 API); the legacy Hailuo endpoints (V1) are also
supported:

  V2: MiniMax-H3 / H3-Highspeed / H3-Lite / H3-Max
      text-to-video, image-to-video (first / last frame), multimodal references
      (reference image / video / audio)
  V1: MiniMax-Hailuo-2.3 / 2.3-Fast / Hailuo-02 / T2V-01(+Director)
      legacy API, supports [camera commands], priced per whole video

Examples:
  python mmx_video.py "Sunset over the sea, slow push in" -o sunset.mp4
  python mmx_video.py "Make the person turn and smile" -o out.mp4 --image portrait.jpg
  python mmx_video.py "Same character running in the rain" -o out.mp4 \
      --ref-image hero.png --ref-video motion.mp4
  python mmx_video.py "Product turntable shot" -o p.mp4 \
      --model MiniMax-H3-Lite --resolution 480P --duration 5
  python mmx_video.py --status 424010985738629              # check a task
  python mmx_video.py --resume 424010985738629 -o out.mp4   # wait for it and download

Environment:
  MINIMAX_API_KEY   pay-as-you-go key (sk-api-...)
  MINIMAX_API_BASE  defaults to https://api.minimax.cn (global site: https://api.minimax.io)
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import mmx_common as mc

V2_MODELS = ("MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite", "MiniMax-H3-Max")
V1_MODELS = (
    "MiniMax-Hailuo-2.3",
    "MiniMax-Hailuo-2.3-Fast",
    "MiniMax-Hailuo-02",
    "T2V-01",
    "T2V-01-Director",
)
RATIOS = ("adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16")
V2_RESOLUTIONS = {
    "MiniMax-H3": ("768P", "2K"),
    "MiniMax-H3-Highspeed": ("480P", "768P"),
    "MiniMax-H3-Lite": ("480P", "768P"),
    "MiniMax-H3-Max": ("480P", "768P"),
}


# --------------------------------------------------------------------------- #
# V2 (H3)
# --------------------------------------------------------------------------- #
def build_v2_payload(args) -> dict:
    model = args.model
    content: list[dict] = [{"type": "text", "text": args.prompt}]

    frames = []
    if args.image:
        frames.append({"type": "image_url", "image_url": {"url": mc.resolve_media(args.image)},
                       "role": "first_frame"})
    if args.last_frame:
        if not args.image:
            mc.die_usage("--last-frame requires --image (the first frame)")
        frames.append({"type": "image_url", "image_url": {"url": mc.resolve_media(args.last_frame)},
                       "role": "last_frame"})

    refs = []
    for p in args.ref_image or []:
        refs.append({"type": "image_url", "image_url": {"url": mc.resolve_media(p)},
                     "role": "reference_image"})
    for p in args.ref_video or []:
        refs.append({"type": "video_url", "video_url": {"url": mc.resolve_media(p)},
                     "role": "reference_video"})
    for p in args.ref_audio or []:
        refs.append({"type": "audio_url", "audio_url": {"url": mc.resolve_media(p)},
                     "role": "reference_audio"})

    if frames and refs:
        mc.die_usage("image-to-video (first/last frame) and multimodal references (--ref-*) "
                     "are mutually exclusive")
    if len(args.ref_image or []) > 9:
        mc.die_usage("--ref-image accepts at most 9 images")
    if len(args.ref_video or []) > 3:
        mc.die_usage("--ref-video accepts at most 3 clips")
    if len(args.ref_audio or []) > 3:
        mc.die_usage("--ref-audio accepts at most 3 clips")

    content += frames or refs

    ratio = args.ratio
    if frames:
        if ratio not in (None, "adaptive"):
            mc.log(f"WARN: image-to-video derives the aspect ratio from the input image; "
                   f"ignoring --ratio {ratio}")
        ratio = "adaptive"
    elif not refs:
        if ratio in (None, "adaptive"):
            mc.die_usage("text-to-video requires an explicit --ratio "
                         "(e.g. 16:9 / 9:16 / 1:1); 'adaptive' is not allowed")
    elif ratio == "adaptive" and model == "MiniMax-H3-Lite":
        mc.die_usage("MiniMax-H3-Lite does not support 'adaptive' with multimodal references; "
                     "pass an explicit --ratio")

    payload = {
        "model": model,
        "content": content,
        "resolution": args.resolution,
        "duration": args.duration,
        "ratio": ratio or "adaptive",
        "generate_audio": not args.no_audio,
    }
    if args.watermark:
        payload["aigc_watermark"] = True
    if args.no_optimize and model == "MiniMax-H3-Max":
        payload["extra"] = {"prompt_expansion_mode": "disabled"}
    return payload


def validate_v2(args) -> None:
    allowed_res = V2_RESOLUTIONS[args.model]
    if args.resolution not in allowed_res:
        mc.die_usage(f"{args.model} supports resolutions: {', '.join(allowed_res)}")
    lo = 5 if args.model == "MiniMax-H3-Max" else 4
    if not lo <= args.duration <= 15:
        mc.die_usage(f"{args.model} duration must be {lo}-15 seconds")
    if args.ratio not in RATIOS + (None,):
        mc.die_usage(f"--ratio must be one of: {', '.join(RATIOS)}")


def create_v2(payload: dict) -> str:
    data = mc.post_json("/v2/video_generation", payload, timeout=120)
    task_id = data.get("task_id") or (data.get("task") or {}).get("id")
    if not task_id:
        raise mc.ApiError(f"no task_id in response: {json.dumps(data, ensure_ascii=False)[:400]}")
    return str(task_id)


def query_v2(task_id: str) -> dict:
    data = mc.get_json(f"/v2/query/video_generation/{task_id}")
    return data.get("task") or data


# --------------------------------------------------------------------------- #
# V1 (legacy Hailuo endpoints)
# --------------------------------------------------------------------------- #
def build_v1_payload(args) -> dict:
    payload = {
        "model": args.model,
        "prompt": args.prompt,
        "duration": args.duration,
        "resolution": args.resolution,
        "prompt_optimizer": not args.no_optimize,
    }
    if args.image:
        payload["first_frame_image"] = mc.resolve_media(args.image)
    if args.last_frame:
        if not args.image:
            mc.die_usage("--last-frame requires --image (the first frame)")
        if args.model not in ("MiniMax-Hailuo-2.3", "MiniMax-Hailuo-02"):
            mc.die_usage(f"{args.model} does not support a last frame")
        payload["last_frame_image"] = mc.resolve_media(args.last_frame)
    if args.ref_image or args.ref_video or args.ref_audio:
        mc.die_usage("--ref-* is only supported by the H3 series (V2 API)")
    return payload


def validate_v1(args) -> None:
    if args.resolution not in ("512P", "720P", "768P", "1080P"):
        mc.die_usage("V1 models support resolutions: 512P / 720P / 768P / 1080P")
    if args.model.startswith("T2V-01"):
        if args.duration != 6:
            mc.die_usage(f"{args.model} only supports 6 seconds")
    elif args.duration not in (6, 10):
        mc.die_usage("Hailuo models support only 6 or 10 seconds")
    if args.model == "MiniMax-Hailuo-2.3-Fast" and not args.image:
        mc.die_usage("MiniMax-Hailuo-2.3-Fast is image-to-video only; pass --image")
    if args.model.startswith("T2V-01") and args.image:
        mc.die_usage(f"{args.model} does not support --image")
    if args.resolution == "512P" and args.model != "MiniMax-Hailuo-02":
        mc.die_usage("512P is only available for MiniMax-Hailuo-02 image-to-video")


def create_v1(payload: dict) -> str:
    data = mc.post_json("/v1/video_generation", payload, timeout=120)
    task_id = data.get("task_id")
    if not task_id:
        raise mc.ApiError(f"no task_id in response: {json.dumps(data, ensure_ascii=False)[:400]}")
    return str(task_id)


def query_v1(task_id: str) -> dict:
    return mc.get_json("/v1/query/video_generation", params={"task_id": task_id})


def fetch_v1_url(task_id: str) -> tuple[str, dict]:
    data = query_v1(task_id)
    if data.get("status") != "Success":
        return "queued", data
    file_id = data.get("file_id")
    if not file_id:
        raise mc.ApiError(f"task succeeded without a file_id: {json.dumps(data, ensure_ascii=False)[:300]}")
    info = mc.get_json("/v1/files/retrieve", params={"file_id": file_id})
    url = (info.get("file") or {}).get("download_url")
    if not url:
        raise mc.ApiError(f"no download_url in response: {json.dumps(info, ensure_ascii=False)[:300]}")
    return url, data


# --------------------------------------------------------------------------- #
# Polling and download
# --------------------------------------------------------------------------- #
def wait_v2(task_id: str, interval: int, max_wait: int) -> tuple[str, dict]:
    elapsed = 0
    while True:
        task = query_v2(task_id)
        status = task.get("status", "unknown")
        if status == "succeeded":
            url = (task.get("content") or {}).get("url")
            if not url:
                raise mc.ApiError("task succeeded but content.url is empty")
            return url, task
        if status in ("failed", "cancelled"):
            err = task.get("error") or {}
            raise mc.ApiError(f"task {status}: {err.get('message') or err} (code {err.get('code')})")
        if elapsed >= max_wait:
            raise mc.ApiError(
                f"timed out after {max_wait}s, task_id={task_id}; resume later with "
                f"--resume {task_id}"
            )
        mc.log(f"  [{elapsed:>3}s] {status} ...")
        time.sleep(interval)
        elapsed += interval


def wait_v1(task_id: str, interval: int, max_wait: int) -> tuple[str, dict]:
    elapsed = 0
    while True:
        url, data = fetch_v1_url(task_id)
        status = data.get("status", "unknown")
        if status == "Success":
            return url, data
        if status == "Fail":
            raise mc.ApiError(f"task failed: {json.dumps(data, ensure_ascii=False)[:300]}")
        if elapsed >= max_wait:
            raise mc.ApiError(
                f"timed out after {max_wait}s, task_id={task_id}; resume later with "
                f"--resume {task_id}"
            )
        mc.log(f"  [{elapsed:>3}s] {status} ...")
        time.sleep(interval)
        elapsed += interval


def download_video(url: str, output: str) -> str:
    dest = output if Path(output).suffix else output + ".mp4"
    size = mc.download(url, dest)
    return f"{dest} ({mc.human(size)})"


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #
def main() -> int:
    p = argparse.ArgumentParser(
        description="MiniMax video generation (China site, pay-as-you-go)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("prompt", nargs="?", help="video description (H3: up to 7000 chars per text item)")
    p.add_argument("-o", "--output", default=None, help="output file (default: output.mp4)")
    p.add_argument("--model", default="MiniMax-H3", choices=V2_MODELS + V1_MODELS)
    p.add_argument("--resolution", default="768P",
                   help="resolution: H3 series 480P/768P/2K (2K is H3 only)")
    p.add_argument("--duration", type=int, default=5, help="duration in seconds: H3 4-15, Hailuo 6/10")
    p.add_argument("--ratio", default="16:9",
                   help="aspect ratio: 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16 / adaptive")
    p.add_argument("--image", default=None, help="first frame (local path / URL / mm_file://)")
    p.add_argument("--last-frame", default=None, help="last frame (requires --image)")
    p.add_argument("--ref-image", action="append", metavar="FILE",
                   help="reference image (repeatable, max 9)")
    p.add_argument("--ref-video", action="append", metavar="FILE",
                   help="reference video (repeatable, max 3)")
    p.add_argument("--ref-audio", action="append", metavar="FILE",
                   help="reference audio (repeatable, max 3)")
    p.add_argument("--no-audio", action="store_true", help="generate a silent video (H3 has audio by default)")
    p.add_argument("--no-optimize", action="store_true", help="disable prompt optimization / expansion")
    p.add_argument("--watermark", action="store_true", help="add an AIGC watermark")
    p.add_argument("--poll-interval", type=int, default=5, help="poll interval in seconds (default: 5)")
    p.add_argument("--max-wait", type=int, default=900, help="max wait in seconds (default: 900)")
    p.add_argument("--status", metavar="TASK_ID", help="only query a task, do not create one")
    p.add_argument("--resume", metavar="TASK_ID", help="wait for an existing task and download it")
    p.add_argument("--dry-run", action="store_true",
                   help="print the request body and cost estimate only (no key needed)")
    p.add_argument("--json", action="store_true", help="machine-readable output")
    args = p.parse_args()

    is_v2 = args.model in V2_MODELS
    output = args.output or "output.mp4"

    # ---- status only ----
    if args.status:
        task = query_v2(args.status) if is_v2 else query_v1(args.status)
        mc.emit(task, True)
        return mc.EXIT_OK

    # ---- wait for an existing task ----
    if args.resume:
        url, task = (wait_v2(args.resume, args.poll_interval, args.max_wait) if is_v2
                     else wait_v1(args.resume, args.poll_interval, args.max_wait))
        saved = download_video(url, output)
        mc.emit({"task_id": args.resume, "file": saved, "task": task}, args.json)
        mc.log(f"OK: {saved}")
        return mc.EXIT_OK

    # ---- create a new task ----
    if not args.prompt:
        mc.die_usage("missing prompt (or use --status / --resume)")

    # V1 defaults to 6 seconds
    if not is_v2 and args.duration == 5:
        args.duration = 6

    if is_v2:
        validate_v2(args)
        payload = build_v2_payload(args)
    else:
        validate_v1(args)
        payload = build_v1_payload(args)

    images = (1 if args.image else 0) + (1 if args.last_frame else 0) + len(args.ref_image or [])
    video_seconds = 0  # input video duration is unknown locally; billed on server side
    est = mc.estimate_video_cost_cny(args.model, args.resolution, args.duration, images, video_seconds)

    if args.dry_run:
        body = {
            "method": "POST",
            "url": mc.api_base() + ("/v2/video_generation" if is_v2 else "/v1/video_generation"),
            "payload": payload,
        }
        if est is not None:
            body["estimated_cny"] = est
        print(json.dumps(body, ensure_ascii=False, indent=2, default=str))
        return mc.EXIT_OK

    mc.log(f"creating task: model={args.model} {args.resolution} {args.duration}s "
           f"ratio={payload.get('ratio', '-')}"
           + (f"  estimate CNY {est}" if est is not None else "  estimate: see pricing page"))

    task_id = create_v2(payload) if is_v2 else create_v1(payload)
    mc.log(f"task_id={task_id}  polling (Ctrl-C, then continue with --resume {task_id})")

    url, task = (wait_v2(task_id, args.poll_interval, args.max_wait) if is_v2
                 else wait_v1(task_id, args.poll_interval, args.max_wait))

    saved = download_video(url, output)
    usage = task.get("usage") or {}
    result = {
        "task_id": task_id,
        "file": saved,
        "model": args.model,
        "resolution": args.resolution,
        "duration": args.duration,
        "usage": usage,
        "estimated_cny": est,
    }
    mc.emit(result if args.json else saved, args.json)
    if usage:
        mc.log(f"usage: {json.dumps(usage, ensure_ascii=False)}")
    if est is not None:
        mc.log(f"estimated cost CNY {est} (MiniMax bills actual usage)")
    return mc.EXIT_OK


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except mc.ApiError as exc:
        mc.log(f"ERROR: {exc}" + (f" [request_id={exc.request_id}]" if exc.request_id else ""))
        raise SystemExit(exc.exit_code)
    except KeyboardInterrupt:
        raise SystemExit(130)
