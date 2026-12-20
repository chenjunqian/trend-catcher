#!/usr/bin/env python3
"""MiniMax text-to-speech (China site, pay-as-you-go key).

Synchronous T2A v2: one request returns the whole clip and, optionally, a
subtitle file with sentence/word timestamps.

Models:
  speech-2.8-hd      newest HD, automatic emotion (default, CNY 3.50 / 10k chars)
  speech-2.8-turbo   fast and cheaper (CNY 2.00 / 10k chars)
  speech-2.6-hd / speech-2.6-turbo / speech-02-* / speech-01-*  earlier generations

Examples:
  python mmx_tts.py "Today on Trend Catcher: three launches worth watching." -o out.mp3
  python mmx_tts.py -f narration.txt -o out.wav --voice presenter_female --subtitle
  python mmx_tts.py "第一段<#0.6#>第二段。" -o out.mp3 --lang Chinese --normalize basic
  python mmx_tts.py "Hello" -o out.mp3 --dry-run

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

MODELS = (
    "speech-2.8-hd",
    "speech-2.8-turbo",
    "speech-2.6-hd",
    "speech-2.6-turbo",
    "speech-02-hd",
    "speech-02-turbo",
    "speech-01-hd",
    "speech-01-turbo",
)
EMOTIONS = ("happy", "sad", "angry", "fearful", "disgusted", "surprised", "calm", "fluent", "whisper")
FORMATS = ("mp3", "wav", "flac", "opus")
SAMPLE_RATES = (8000, 16000, 22050, 24000, 32000, 44100)
BITRATES = (32000, 64000, 128000, 256000)
MAX_TEXT_CHARS = 10000
STREAM_HINT_CHARS = 3000


def _fmt_from_path(path: str) -> str:
    return {".mp3": "mp3", ".wav": "wav", ".flac": "flac", ".opus": "opus"}.get(
        Path(path).suffix.lower(), "mp3"
    )


def read_text(args) -> str:
    if args.text is not None and args.file is not None:
        mc.die_usage("pass text as an argument or with --file, not both")
    if args.file is None:
        if args.text is None:
            mc.die_usage("text is required: pass it as an argument or with --file")
        return args.text
    if args.file == "-":
        return sys.stdin.read()
    p = Path(args.file)
    if not p.is_file():
        mc.die_usage(f"text file not found: {args.file}")
    return p.read_text(encoding="utf-8")


def validate(args, text: str, fmt: str) -> None:
    if not text.strip():
        mc.die_usage("text is empty")
    if len(text) > MAX_TEXT_CHARS:
        mc.die_usage(
            f"text is {len(text)} characters, over the {MAX_TEXT_CHARS} limit of one sync request; "
            "split it into chunks and synthesize each chunk"
        )
    if len(text) > STREAM_HINT_CHARS:
        mc.log(f"WARN: text is {len(text)} characters; MiniMax recommends streaming above "
               f"{STREAM_HINT_CHARS}. Sync still accepts it, but the request may take a while.")
    if not 0.5 <= args.speed <= 2:
        mc.die_usage("--speed must be between 0.5 and 2")
    if not 0 < args.volume <= 10:
        mc.die_usage("--volume must be in (0, 10]")
    if not -12 <= args.pitch <= 12:
        mc.die_usage("--pitch must be between -12 and 12")
    if args.emotion == "whisper" and args.model in ("speech-2.8-hd", "speech-2.8-turbo"):
        mc.die_usage("--emotion whisper is not supported by speech-2.8 models; use speech-2.6 or earlier")
    if args.normalize == "quality" and args.model not in (
        "speech-2.8-hd", "speech-2.8-turbo", "speech-2.6-hd", "speech-2.6-turbo"
    ):
        mc.log(f"WARN: --normalize quality is only supported by speech-2.8 and speech-2.6 models; "
               f"{args.model} will fall back to basic normalization")
    if args.bitrate is not None and fmt != "mp3":
        mc.log(f"WARN: --bitrate only applies to mp3 output; ignored for {fmt}")
    suffix_fmt = _fmt_from_path(args.output)
    if args.format is not None and Path(args.output).suffix.lower() in (".mp3", ".wav", ".flac", ".opus"):
        if suffix_fmt != args.format:
            mc.log(f"WARN: writing {args.format} bytes to {args.output} (the suffix disagrees)")


def build_payload(args, text: str, fmt: str) -> dict:
    voice_setting: dict = {
        "voice_id": args.voice,
        "speed": args.speed,
        "vol": args.volume,
        "pitch": args.pitch,
    }
    if args.emotion:
        voice_setting["emotion"] = args.emotion

    audio_setting: dict = {
        "sample_rate": args.sample_rate,
        "format": fmt,
        "channel": args.channel,
    }
    if fmt == "mp3":
        audio_setting["bitrate"] = args.bitrate or 128000

    payload: dict = {
        "model": args.model,
        "text": text,
        "stream": False,
        "voice_setting": voice_setting,
        "audio_setting": audio_setting,
        "language_boost": args.lang,
        "output_format": "hex",
        "subtitle_enable": bool(args.subtitle),
    }
    if args.subtitle:
        payload["subtitle_type"] = args.subtitle_type
    if args.normalize:
        payload["text_normalization_mode"] = args.normalize
    if args.pronounce:
        payload["pronunciation_dict"] = {"tone": list(args.pronounce)}
    if args.watermark:
        payload["aigc_watermark"] = True
    return payload


def save_subtitle(data: dict, data_obj: dict, output: str) -> str | None:
    url = data_obj.get("subtitle_file") or (data.get("extra_info") or {}).get("subtitle_file")
    if not url:
        return None
    dest = str(Path(output).with_suffix(".subtitles.json"))
    size = mc.download(url, dest)
    mc.log(f"subtitle -> {dest} ({mc.human(size)})")
    return dest


def main() -> int:
    p = argparse.ArgumentParser(
        description="MiniMax text-to-speech, sync T2A v2 (China site, pay-as-you-go)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("text", nargs="?", default=None,
                   help="text to synthesize (under 10000 chars; newline separates paragraphs; "
                        "use <#1.5#> for a 1.5s pause)")
    p.add_argument("-f", "--file", default=None,
                   help="read text from a UTF-8 file ('-' reads stdin)")
    p.add_argument("-o", "--output", required=True, help="output audio file, e.g. out.mp3")
    p.add_argument("--model", default="speech-2.8-hd", choices=MODELS)
    p.add_argument("-v", "--voice", default="male-qn-qingse",
                   help="voice_id (e.g. presenter_male, presenter_female, female-shaonv)")
    p.add_argument("--speed", type=float, default=1.0, help="speech speed, 0.5-2.0")
    p.add_argument("--volume", type=float, default=1.0, help="volume, (0, 10]")
    p.add_argument("--pitch", type=int, default=0, help="pitch shift, -12 to 12")
    p.add_argument("--emotion", default=None, choices=EMOTIONS,
                   help="emotion tag (default: model picks; whisper is speech-2.6 or earlier only)")
    p.add_argument("--lang", default="auto",
                   help="language_boost: auto / Chinese / Chinese,Yue / English / Japanese / ...")
    p.add_argument("--format", default=None, choices=FORMATS,
                   help="audio format (default: inferred from -o, falling back to mp3)")
    p.add_argument("--sample-rate", type=int, default=32000, choices=SAMPLE_RATES)
    p.add_argument("--bitrate", type=int, default=None, choices=BITRATES,
                   help="mp3 bitrate only (default: 128000)")
    p.add_argument("--channel", type=int, default=1, choices=[1, 2], help="1 mono, 2 stereo")
    p.add_argument("--normalize", default=None, choices=["basic", "quality"],
                   help="text_normalization_mode for reading numbers/dates; quality needs 2.8 or 2.6")
    p.add_argument("--subtitle", action="store_true",
                   help="also fetch the timestamped subtitle JSON (saved next to the audio)")
    p.add_argument("--subtitle-type", default="sentence", choices=["sentence", "word"],
                   help="subtitle granularity (default: sentence)")
    p.add_argument("--pronounce", action="append", metavar="TEXT/READ",
                   help='custom pronunciation, repeatable, e.g. "处理/(chu3)(li3)"')
    p.add_argument("--watermark", action="store_true", help="add an AIGC audio watermark")
    p.add_argument("--dry-run", action="store_true",
                   help="print the request body and estimate only (no key needed)")
    p.add_argument("--json", action="store_true", help="machine-readable output")
    args = p.parse_args()

    text = read_text(args)
    fmt = args.format or _fmt_from_path(args.output)
    validate(args, text, fmt)
    payload = build_payload(args, text, fmt)

    billable = mc.billable_char_count(text)
    est = mc.estimate_tts_cost_cny(args.model, billable)
    mc.ensure_dir(args.output)

    if args.dry_run:
        body = {
            "method": "POST",
            "url": mc.api_base() + "/v1/t2a_v2",
            "payload": payload,
            "billable_characters": billable,
        }
        if est is not None:
            body["estimated_cny"] = est
        print(json.dumps(body, ensure_ascii=False, indent=2))
        return mc.EXIT_OK

    mc.log(f"POST {mc.api_base()}/v1/t2a_v2  model={args.model} voice={args.voice} "
           f"chars={len(text)} billable={billable}" + (f"  estimate CNY {est}" if est is not None else ""))
    data = mc.post_json("/v1/t2a_v2", payload)

    data_obj = data.get("data")
    if not isinstance(data_obj, dict) or not data_obj.get("audio"):
        raise mc.ApiError(f"no audio in response: {json.dumps(data, ensure_ascii=False)[:400]}")
    try:
        raw = bytes.fromhex(data_obj["audio"])
    except (ValueError, TypeError):
        raise mc.ApiError("response audio is not valid hex") from None
    if not raw:
        raise mc.ApiError("response audio is empty")

    Path(args.output).write_bytes(raw)

    subtitle_file = save_subtitle(data, data_obj, args.output) if args.subtitle else None
    extra = data.get("extra_info") or {}
    usage_chars = extra.get("usage_characters")
    cost = mc.estimate_tts_cost_cny(args.model, usage_chars) if isinstance(usage_chars, int) else est
    if cost is not None:
        mc.log(f"estimated cost CNY {cost}" + (" (from usage_characters)" if usage_chars else ""))
    audio_ms = extra.get("audio_length")
    if isinstance(audio_ms, int):
        mc.log(f"audio {audio_ms / 1000:.2f}s, {mc.human(len(raw))}")

    result = {
        "model": args.model,
        "voice": args.voice,
        "format": fmt,
        "file": args.output,
        "bytes": len(raw),
        "audio_length_ms": audio_ms,
        "sample_rate": extra.get("audio_sample_rate"),
        "usage_characters": usage_chars,
        "billable_characters": billable,
        "estimated_cny": cost,
        "subtitle_file": subtitle_file,
        "request_id": data.get("trace_id") or data.get("request_id"),
        "usage": extra,
    }
    mc.emit(result if args.json else f"{args.output} ({mc.human(len(raw))})", args.json)
    return mc.EXIT_OK


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except mc.ApiError as exc:
        mc.log(f"ERROR: {exc}" + (f" [request_id={exc.request_id}]" if exc.request_id else ""))
        raise SystemExit(exc.exit_code)
    except KeyboardInterrupt:
        raise SystemExit(130)
