# Troubleshooting

## Exit codes

| Code | Meaning |
|---|---|
| 0 | success |
| 1 | other error (task failure, timeout, download failure) |
| 2 | usage error (local validation, no request sent, nothing billed) |
| 3 | auth failure (401) |
| 4 | insufficient balance (402) |
| 5 | content safety (422) |
| 6 | rate limited (429) |
| 130 | interrupted with Ctrl-C |

## Common API error codes

| Code | Scenario | Fix |
|---|---|---|
| `1004` | missing / invalid key | check `MINIMAX_API_KEY` is a China-site `sk-api-...` key |
| `2049` | invalid API key | key deleted or mistyped; recreate it on platform.minimax.cn |
| `1008` | insufficient balance | top up at platform.minimax.cn/user-center/payment/balance |
| `2053` | insufficient credits | M Plan credits path; not used by pay-as-you-go |
| `2067` / `2068` | M Plan quota exhausted / model not in plan | this skill does not use M Plan; you passed an `sk-cp-` key |
| `1002` | rate limited (IPM etc.) | back off and retry; image `-n` counts per image |
| `1026` | input text/reference blocked | reword the prompt; replace reference media |
| `1027` | output blocked by content safety | change prompt/seed; that image is not billed |
| `2013` | invalid parameter (size, ratio, content shape) | read the message; verify with `--dry-run` |
| `1001` | wait timeout | retry with shorter duration / lower resolution |

## Symptom -> cause

**"login fail ... Please carry the API secret key"**
The key is not applied. Check `echo $MINIMAX_API_KEY`. If it starts with `sk-cp-`
(M Plan subscription key), switch to a pay-as-you-go `sk-api-` key.

**Image request hangs for a long time**
H3-Image can take up to 600s server-side. The scripts default to a 600s timeout. Do not
retry with a shorter timeout - the endpoint is **not idempotent**, so a retry generates
and bills again.

**Only some images succeeded**
Expected: `data` always has `n` entries and failed ones carry `error`. The scripts save
what succeeded, report failures on stderr, and billing follows the successful count.

**Video stuck in queued / running**
Queueing at peak times, especially H3 2K and long durations. Use `--status <task_id>`,
or `--resume <task_id> -o out.mp4` to keep waiting. Task records are kept for 7 days.

**Download link expired**
`content.url` and image `url`s are time-limited (images: 24 hours). The scripts download
immediately; if you only stored the URL you have to regenerate (and pay again).

**"image-to-video and multimodal references are mutually exclusive"**
`--image/--last-frame` cannot be combined with `--ref-image/--ref-video/--ref-audio`.
Pick one mode.

**"text-to-video requires an explicit --ratio"**
H3 text-to-video does not accept `adaptive`; pass a concrete ratio such as `16:9`.
Image-to-video is always adaptive (the scripts handle it and log a warning).

**Local upload fails with 30MB / 64MB**
Inline assets are capped at 30MB and the whole request body at 64MB. Upload large files to
the platform and use `mm_file://<file_id>`, or host them at a public URL.

**Cost higher than expected**
Video cost = output seconds + input video seconds + images beyond the free quota; H3 2K is
CNY 0.80/s. Run with `--dry-run` first and read `estimated_cny`.

**Text over 10,000 characters for TTS**
The sync TTS endpoint rejects (or truncates) long inputs above 10,000 characters, and
MiniMax recommends streaming above 3,000. Split the copy into scenes/sentences and call
`mmx_tts.py` once per chunk, then join the files with ffmpeg if needed.

**TTS audio is silent / `data` is null**
Some failures return `"data": null` with a non-zero `base_resp.status_code`. The script
raises that message as an error instead of crashing; check the error code table above.

**TTS `subtitle_file` link expired**
The subtitle URL is valid for 24 hours only. The script downloads it immediately next to
the audio (`<output>.subtitles.json`) when `--subtitle` is passed.

**TTS cost higher than expected**
Billing counts one Chinese character as **2** characters (letters/punctuation/spaces as 1).
Check `billable_characters` in `--dry-run` and `usage_characters` in `extra_info`.

**Want the global site**
`export MINIMAX_API_BASE=https://api.minimax.io`. Prices are in USD there and the balance
is separate from the China-site account.

## Self-check

```bash
python3 -m py_compile scripts/*.py                       # syntax
MINIMAX_API_KEY=sk-api-x python3 scripts/mmx_image.py "t" -o /tmp/t.png --dry-run   # request shape
MINIMAX_API_KEY=sk-api-x python3 scripts/mmx_image.py "t" -o /tmp/t.png             # expect 401 / exit 3
MINIMAX_API_KEY=sk-api-x python3 scripts/mmx_tts.py "t" -o /tmp/t.mp3 --dry-run     # body + billable chars + cost
```
