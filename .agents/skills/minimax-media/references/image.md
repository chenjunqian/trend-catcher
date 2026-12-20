# Image API reference (China site)

Base URL: `https://api.minimax.cn`. Auth: `Authorization: Bearer <sk-api-key>`.

## 1. MiniMax-H3-Image (recommended)

- Text-to-image: `POST /v1/images/generations`
- Image editing: `POST /v1/images/edits` (`images` array, 1-16 references)
- Synchronous; the server may take up to **600s**. **Not idempotent**: retrying after
  a timeout or disconnect generates (and bills) again.

### Request parameters

| Parameter | Type | Notes |
|---|---|---|
| `model` | string | `MiniMax-H3-Image` / `MiniMax-H3-Image-Highspeed` |
| `prompt` | string | up to 32000 chars; with enhancement disabled only the first ~4096 tokens are read |
| `n` | int | 1-10, default 1 |
| `size` | string | `WIDTHxHEIGHT` (e.g. `2720x1536`) or `auto`. Area 655,360-20,000,000 px, aspect ratio 1:3-3:1. Cannot be combined with `aspect_ratio`/`area` |
| `aspect_ratio` | string | default `auto`; `X:Y` with ratio 1:3-3:1 |
| `area` | string | `1K` / `2K` / `4K`, default `4K` (the scripts lower it to `1K` to save money); only usable when `size` is `auto` or omitted |
| `output_format` | string | `png` / `jpeg` / `jpg` / `webp`, default `jpeg` |
| `response_format` | string | `url` (default, valid 24 hours) or `b64_json` |
| `disable_prompt_enhanced` | bool | default `false`. When `true` you must pass `size` or `aspect_ratio` |
| `output_compression` | int | 0-100, jpeg/webp only |
| `stream` | bool | SSE, one event per image; only with `url` |
| `aigc_watermark` | bool | visible AIGC watermark |
| `images` | array | edits only: `[{"image_url": "https://..."}]`; accepts public URL / `data:<mime>;base64,...` / `mm_file://<file_id>` |

### Response

```json
{
  "created": 1792308678,
  "data": [
    {"url": "https://...", "size": "2720x1536", "revised_prompt": "..."},
    {"error": {"code": "1027", "message": "output image failed content safety check"}}
  ],
  "output_format": "jpeg",
  "usage": {
    "generated_images": 1,
    "total_tokens": 7254, "input_tokens": 3174, "output_tokens": 4080,
    "input_tokens_details": {"text_tokens": 3174, "image_tokens": 0},
    "output_tokens_details": {"image_tokens": 4080}
  },
  "request_id": "..."
}
```

- `data` always has `n` entries, in generation order; failed entries only carry `error`.
- HTTP is 200 as soon as one image succeeds, so **check every `data[].error`**.
  Only an all-failed request returns 402/422/500.
- Billing counts successful images only (via `usage`).

## 2. image-01 / image-01-live (legacy, cheapest)

`POST /v1/image_generation`

| Parameter | Notes |
|---|---|
| `model` | `image-01` / `image-01-live` |
| `prompt` | up to 1500 chars |
| `aspect_ratio` | `1:1` `16:9` `4:3` `3:2` `2:3` `3:4` `9:16` (`21:9` for image-01 only) |
| `width` / `height` | 512-2048, multiples of 8; `aspect_ratio` wins if both are set |
| `n` | 1-9 |
| `response_format` | `url` or `base64` (note: `base64`, not `b64_json`) |
| `prompt_optimizer` | bool, default `false` |
| `seed` | for reproducibility |
| `style` | image-01-live only: `{"style_type": "comic|vivid|medieval|watercolor", "style_weight": 0.8}` |
| `aigc_watermark` | bool |

Response: `data.image_urls[]` or `data.image_base64[]`, plus `metadata.success_count` /
`metadata.failed_count` and `base_resp` (`status_code == 0` means success; HTTP stays 200).

This endpoint is **text-to-image only**; use H3-Image when you need references or editing.

Two response quirks the scripts already handle:

- `data` is an **object** (`{"image_urls": [...]}`), not an array like H3-Image returns;
- images always come back as **JPEG** regardless of the requested extension, so the script
  renames the saved file to match the real bytes (`out.png` -> `out.jpg`).

## 3. Cost checks

- H3-Image is token-billed: `input_tokens x CNY 15/M + output_tokens x CNY 25/M`
  (Highspeed output is CNY 50/M). Roughly CNY 0.143 per 1K image, 0.153 per 2K,
  0.226 per 4K (4K has a limited-time 50% discount).
- image-01 is a flat CNY 0.025 per image.
- The scripts print `usage` and the derived estimate.

## 4. Tuning tips

- Explore at `--area 1K`, then regenerate at `--area 2K/4K` once you like the composition.
- For reproducible results: `--model image-01 --seed 12345`.
- Chinese prompts work fine. Best results come from "subject + composition/shot size +
  lighting + material/style + aspect".
