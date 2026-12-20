# Pricing and cost reference (CNY, pay-as-you-go, China site)

> Source: `platform.minimax.cn/docs/pricing/overview` (snapshot taken when this skill was
> written; MiniMax may change prices). The hardcoded table used by the scripts lives in
> `scripts/mmx_common.py` - update both places together.

## Speech (TTS, billed per billed character)

| Billing item | Model | CNY per 10k chars |
|---|---|---|
| Sync TTS | `speech-2.8-hd` | 3.50 |
| Sync TTS | `speech-2.8-turbo` | 2.00 |
| Sync TTS | `speech-2.6-hd` / `speech-02-hd` / `speech-01-hd` | 3.50 |
| Sync TTS | `speech-2.6-turbo` / `speech-02-turbo` / `speech-01-turbo` | 2.00 |
| Async long-text TTS | same per model | same |
| Voice design / fast clone | - | CNY 9.90 per voice (not covered by this skill) |

**Billing character rule:** one Chinese character counts as **2** characters; English
letters, Greek letters, punctuation, symbols, spaces and newlines count as **1** each.
The response's `extra_info.usage_characters` is the billed number.

Typical totals:

| Task | Billed chars | Cost |
|---|---|---|
| One short English sentence (~80 letters/spaces) | 80 | ~CNY 0.03 |
| One minute of Mandarin narration (~200 汉字) | 400 | ~CNY 0.14 (`2.8-hd`) / ~CNY 0.08 (`2.8-turbo`) |
| 10,000-character Chinese script | 20,000 | CNY 7.00 (`2.8-hd`) / CNY 4.00 (`2.8-turbo`) |

## Video (H3 series, billed per output second)

| Model | 480P | 768P | 2K | Input image (beyond free quota) | Free images |
|---|---|---|---|---|---|
| `MiniMax-H3` | - | CNY 0.50/s | CNY 0.80/s | CNY 0.20 each | first 5 |
| `MiniMax-H3-Highspeed` | CNY 0.26/s | CNY 0.40/s | - | CNY 0.20 each | first 5 |
| `MiniMax-H3-Lite` | CNY 0.16/s | CNY 0.26/s | - | CNY 0.13 each | first 5 |
| `MiniMax-H3-Max` | CNY 0.33/s | CNY 0.50/s | - | CNY 0.50 each | first 2 |

- Input video is billed as "input duration x the model's output-resolution rate";
  reference audio is free.
- All task types (t2v / i2v / fl2v / ref) cost the same for a given model + resolution.
- Video regeneration (768P to 2K): CNY 0.30/s, and the original task's input media is billed again.

### Typical totals

| Task | Cost |
|---|---|
| H3-Lite 480P 4s | CNY 0.64 |
| H3-Lite 480P 5s | CNY 0.80 |
| H3-Lite 768P 5s | CNY 1.30 |
| H3-Highspeed 768P 5s | CNY 2.00 |
| H3 768P 5s | CNY 2.50 |
| H3 768P 10s | CNY 5.00 |
| H3 2K 5s | CNY 4.00 |
| H3 2K 10s | CNY 8.00 |
| H3 768P 5s + 3 reference images | CNY 2.50 (first 5 are free) |
| H3 768P 5s + 8 reference images | CNY 2.50 + 3 x 0.20 = CNY 3.10 |

## Video (legacy Hailuo, billed per whole video)

| Model | Spec | Price |
|---|---|---|
| `MiniMax-Hailuo-2.3` | 768P 6s / 768P 10s / 1080P 6s | CNY 2.00 / 4.00 / 3.50 |
| `MiniMax-Hailuo-02` | 768P 6s / 768P 10s / 1080P 6s | CNY 2.00 / 4.00 / 3.50 |
| `MiniMax-Hailuo-02` | 512P 6s / 512P 10s | CNY 0.60 / 1.00 |
| `MiniMax-Hailuo-2.3-Fast` | 768P 6s / 768P 10s / 1080P 6s | CNY 1.35 / 2.25 / 2.31 |

## Images

| Model | Billing | Reference price |
|---|---|---|
| `image-01` / `image-01-live` | per image | CNY 0.025 |
| `MiniMax-H3-Image` | tokens: input CNY 15/M, output CNY 25/M | 1K ~0.143; 2K ~0.153; 4K ~0.226 (4K limited-time 50% off) |
| `MiniMax-H3-Image-Highspeed` | tokens: input CNY 15/M, output CNY 50/M | 1K ~0.232; 4K ~0.428 (50% off) |

Image editing (H3-Image):

| Scenario | 1K output | 2K output | 4K output |
|---|---|---|---|
| 1 reference image | CNY 0.174 | 0.175 | 0.240 (50% off) |
| 3 reference images | CNY 0.235 | 0.275 | 0.261 (50% off) |

> Actual billing is token-based and includes tokens produced by prompt enhancement.
> Disabling enhancement saves a little input.

## Pay-as-you-go vs M Plan

| | Pay-as-you-go (this skill) | M Plan |
|---|---|---|
| Barrier | top up the balance, no monthly fee | from CNY 490/year (Go) |
| Billing | per use | quota windows (5-hour / weekly) |
| H3 series video | yes - officially "pay-as-you-go API only" | no |
| Best for | occasional image/video/speech jobs | daily heavy use |

Rule of thumb: under ~100 images and ~10 clips per month, pay-as-you-go is almost always
cheaper (100 x 1K images ~ CNY 14.3; 10 x 5s 768P H3 clips ~ CNY 25).
