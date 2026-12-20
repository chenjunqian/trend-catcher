---
name: minimax-media
description: Generate images, videos and speech through MiniMax's Open Platform pay-as-you-go API (China site) without an M Plan subscription. Use when the user asks for text-to-image, image editing, text-to-video, image-to-video, first/last-frame video, voice-over / narration / TTS, or videos with MiniMax-H3, H3-Image, or Hailuo models. Includes cost estimates, async task polling, subtitle timestamps, result download, and error handling.
license: MIT
compatibility: requires python3.9+ (standard library only, no third-party packages) and MINIMAX_API_KEY
---

# MiniMax image / video / speech generation (China site, pay-as-you-go)

Calls the official REST API and bills against account balance. **No M Plan subscription
and no `mmx-cli` install required.**

## Prerequisites

```bash
export MINIMAX_API_KEY="sk-api-..."   # China site: platform.minimax.cn > API Keys > Create new secret key
# default base = https://api.minimax.cn (global site only: export MINIMAX_API_BASE=https://api.minimax.io)
```

- You must use a **pay-as-you-go key** (`sk-api-...`). `sk-cp-...` is an M Plan
  subscription key and does not share quota with pay-as-you-go billing.
- If the key is missing the scripts fail fast with the key page URL, so check
  `test -n "$MINIMAX_API_KEY"` before blaming the script. Never write keys into files,
  scripts, or prompts; read them from the environment only.
- Persisting the key (shell profile, direnv, CI secrets) is documented in `README.md`
  under "Configure the API key"; point the user there if they ask how to set it up.

## Three scripts

All live in this skill's `scripts/` directory. Invoke them by absolute path:

```bash
python3 <skill>/scripts/mmx_image.py "<prompt>" -o out.png [...]
python3 <skill>/scripts/mmx_video.py "<prompt>" -o out.mp4 [...]
python3 <skill>/scripts/mmx_tts.py "<text>" -o out.mp3 [...]
```

All support `--dry-run` (prints the request body plus cost estimate, needs no key) and
`--json` (machine-readable output). stdout carries results only; progress and warnings go
to stderr.

### Images

```bash
# Default: MiniMax-H3-Image, 1K area, ~CNY 0.14 per image
python3 scripts/mmx_image.py "An orange cat napping on a sunny windowsill, warm afternoon light, film look" -o cat.png

# Ratio / area / count
python3 scripts/mmx_image.py "Cyberpunk city at night" -o city.png --ratio 16:9 --area 2K -n 3

# Image editing (1-16 references, addressed as Picture 1/2/... in order)
python3 scripts/mmx_image.py "Replace the cat in Picture 1 with the dog in Picture 2, keep the background" \
  -o edit.png --image cat.jpg --image dog.png

# Cheapest: legacy image-01, CNY 0.025 per image (text-to-image only)
python3 scripts/mmx_image.py "Minimal poster" -o poster.png --model image-01 --ratio 9:16
```

- `--area` defaults to **1K** (the script lowers cost for you); pass `--area 2K` or `4K` explicitly.
- `--size 2720x1536` sets exact dimensions (cannot be combined with `--ratio/--area`).
- `--no-enhance` disables prompt enhancement (more predictable, fewer tokens); it then
  requires `--size` or `--ratio`.
- Multiple images become `out-0.png`, `out-1.png`, ...; partial failures do not abort the
  run and their reasons go to stderr.

### Videos

```bash
# Default: MiniMax-H3, 768P, 5s, 16:9, with audio, ~CNY 2.50
python3 scripts/mmx_video.py "Sunset over the sea, slow push in, waves breaking on the rocks" -o sunset.mp4

# Budget: H3-Lite 480P 5s ~CNY 0.80; everyday: H3-Highspeed 768P 5s ~CNY 2.00
python3 scripts/mmx_video.py "Steam rising from a coffee cup" -o coffee.mp4 --model MiniMax-H3-Lite --resolution 480P

# Image-to-video (first frame)
python3 scripts/mmx_video.py "Make the person turn and smile" -o move.mp4 --image portrait.jpg

# First and last frame
python3 scripts/mmx_video.py "Transition from day to night" -o day2night.mp4 --image day.jpg --last-frame night.jpg

# Multimodal references (character / motion / voice consistency); mutually exclusive with frames
python3 scripts/mmx_video.py "Same character running in the rain" -o rain.mp4 \
  --ref-image hero.png --ref-video motion.mp4

# Legacy API (supports [camera commands], priced per whole clip)
python3 scripts/mmx_video.py "City at night [Push in]" -o city.mp4 --model MiniMax-Hailuo-2.3
```

- `--ratio` defaults to `16:9`. **Text-to-video needs a concrete ratio** (`adaptive` is
  rejected). Image-to-video is forced to `adaptive` and the script warns you.
- Duration: H3 series `4-15` (H3-Max `5-15`); Hailuo series `6` or `10` only.
- Tasks are async; the script polls and downloads. After an interrupt use
  `--resume <task_id>`; inspect with `--status <task_id>`.
- Output URLs are **time-limited**; the script writes the file immediately. Never store
  only the URL.

### Speech (TTS)

```bash
# Default: speech-2.8-hd, voice male-qn-qingse, 32 kHz mono mp3, CNY 3.50 / 10k billed chars
python3 scripts/mmx_tts.py "Today on Trend Catcher: three launches worth watching." -o out.mp3

# Narration from a script file, with timestamps for captions
python3 scripts/mmx_tts.py -f script.txt -o narration.wav --voice presenter_female --subtitle

# Cheaper / faster model, Chinese boost, explicit paragraph pause
python3 scripts/mmx_tts.py "第一段<#0.6#>第二段。" -o zh.mp3 --model speech-2.8-turbo --lang Chinese --normalize basic
```

- Sync request: under **10,000 characters** per call (above 3,000 MiniMax recommends streaming;
  the script warns but still accepts it). Split longer scripts yourself.
- Billing: **1 Chinese character = 2 billing characters**, every other character = 1.
  `--dry-run` prints both the billable count and the CNY estimate.
- `--voice` accepts any system, cloned or designed `voice_id` (common ones: `presenter_male`,
  `presenter_female`, `male-qn-qingse`, `female-shaonv`, `English_Graceful_Lady`).
- Insert `<#1.5#>` in the text for a 1.5s pause; `--pronounce` fixes readings of proper nouns.
- `--subtitle` saves `<output>.subtitles.json` next to the audio (sentence or word timestamps).
- Output format is inferred from `-o` (`.mp3`, `.wav`, `.flac`, `.opus`); `--format` overrides.
- `--normalize basic|quality` improves reading of numbers, dates and units (`quality` is
  speech-2.8 / 2.6 only and slower).

## Rules (important)

1. **Estimate before spending.** Video is billed per second (H3 2K is CNY 0.80/s):
   - if the estimate for one job exceeds CNY 5, run `--dry-run` and show the user the
     parameters plus estimated cost, then wait for confirmation;
   - for quick tests use `--model MiniMax-H3-Lite --resolution 480P --duration 4-5`.
2. **Prefer the H3 series** (current flagship, pay-as-you-go only). Use Hailuo only when
   the user explicitly wants the legacy endpoint or `[camera commands]`.
3. **Do not** push the user toward an M Plan or an `mmx-cli` install; this skill is the
   pay-as-you-go alternative.
4. **Do not** persist the API key in scripts, repos, or this file. Read `MINIMAX_API_KEY`.
5. Prefer public URLs for input media. The scripts convert local files to data URIs
   automatically, but each asset is capped at 30MB and the request body at 64MB.
6. Content-safety failures are per image: failed images are not billed, so rely on the
   returned `usage` to see what you actually paid for.
7. Speech is billed per character (`usage_characters` in `extra_info`): 1 Chinese character
   counts as 2, everything else as 1. `speech-2.8-hd` is CNY 3.50 / 10k chars and
   `speech-2.8-turbo` is CNY 2.00 / 10k chars, so a 1-minute narration costs well under
   CNY 0.20.

## Further reading

- `references/image.md` - full image parameters, response shape, sizing rules
- `references/audio.md` - TTS parameters, voices, pause markers, subtitles, response shape
- `references/video.md` - H3 V2 and Hailuo V1 parameters, content combinations, media limits
- `references/pricing.md` - official CNY price tables and cost examples
- `references/troubleshooting.md` - error codes, timeouts, downloads, key types
- `examples/prompts.md` - prompt templates and camera commands
- `README.md` - project overview, installing into pi / Claude Code, differences from mmx-cli
