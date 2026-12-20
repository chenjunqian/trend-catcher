# Video API reference (China site)

Base URL: `https://api.minimax.cn`. Auth: `Authorization: Bearer <sk-api-key>`.
Every video endpoint is **asynchronous**: create a task, poll it, then download the result.

---

## A. H3 series (V2, recommended)

### Create: `POST /v2/video_generation`

| Parameter | Required | Notes |
|---|---|---|
| `model` | yes | `MiniMax-H3` / `MiniMax-H3-Highspeed` / `MiniMax-H3-Lite` / `MiniMax-H3-Max` |
| `content` | yes | array, must contain one non-empty `text` item; see the table below |
| `resolution` | yes | H3: `768P` / `2K`; the other three: `480P` / `768P` |
| `duration` | yes | H3/Highspeed/Lite: 4-15; H3-Max: 5-15 |
| `ratio` | conditional | `adaptive` / `21:9` / `16:9` / `4:3` / `1:1` / `3:4` / `9:16`. **Text-to-video requires it and may not be `adaptive`**; image-to-video is always adaptive; H3-Lite does not support `adaptive` with references |
| `generate_audio` | no | default `true` (video with audio) |
| `extra.prompt_expansion_mode` | no | H3-Max only: `disabled` / `balanced` / `quality` |
| `aigc_watermark` | no | default `false` |
| `callback_url` | no | status webhook (must echo `challenge` within 3s) |
| `response_format` | no | `task` (default, wrapped in `task`) or `flat` |

#### content combinations

| Scenario | content |
|---|---|
| text-to-video (t2v) | `[text]` |
| image-to-video (first frame) | `[text, image_url(role=first_frame or omitted)]` |
| image-to-video (last frame) | `[text, image_url(role=last_frame)]` |
| first & last frame (fl2v) | `[text, image_url(first_frame), image_url(last_frame)]` |
| multimodal reference (ref) | `[text, image_url(reference_image)*<=9, video_url(reference_video)*<=3, audio_url(reference_audio)*<=3]` |

- First/last frame and `reference_*` are **mutually exclusive**.
- `url` accepts a public URL, `mm_file://<file_id>`, or `data:<mime>;base64,...`.

#### Media limits

- Request body <= **64MB** (Base64 inflates by ~33%; use URLs for large files)
- Images: JPG/PNG/WEBP/HEIC/HEIF, <=30MB, 256-5760 px per side, aspect ratio 0.4-2.5;
  first frame <=1, last frame <=1, reference images <=9
- Video: MP4/MOV, H.264/H.265 + AAC/MP3, <=50MB, 2-15s per clip, <=15s total, 23.976-60 fps
- Audio: WAV/MP3, <=15MB, 2-15s per clip, <=15s total

### Query: `GET /v2/query/video_generation/{task_id}`

- Only tasks from the last **7 days** can be queried.
- `status`: `queued` / `running` / `succeeded` / `failed` / `cancelled`
- On success: `task.content.url` (time-limited download link)
- On failure: `task.error.code` / `task.error.message`
- `task.usage`: `output_seconds`, `input_seconds`, `input_image_count`,
  `input_audio_seconds`, etc. - use it to verify billing

Example:

```json
{"task": {"id": "424010985738629", "model": "MiniMax-H3", "status": "succeeded",
          "content": {"url": "https://.../output.mp4"},
          "resolution": "2K", "duration": 5, "ratio": "16:9",
          "usage": {"output_seconds": 5, "input_image_count": 1},
          "task_type": "generation", "modality": "video"}}
```

Related endpoints (not wrapped by this skill): `/v2/h3_context_ir` (returns an enhanced
prompt only), `/v2/video_regeneration` (768P to 2K), task list, cancel/delete.

---

## B. Legacy Hailuo endpoints (V1)

### Create: `POST /v1/video_generation`

| Parameter | Notes |
|---|---|
| `model` | `MiniMax-Hailuo-2.3` / `MiniMax-Hailuo-2.3-Fast` / `MiniMax-Hailuo-02` / `T2V-01` / `T2V-01-Director` |
| `prompt` | up to 2000 chars; supports `[camera commands]` |
| `duration` | 6 or 10 (T2V-01 series: 6 only) |
| `resolution` | `512P` (Hailuo-02 image-to-video only) / `720P` / `768P` / `1080P` |
| `first_frame_image` | first frame (URL or data URI) |
| `last_frame_image` | last frame (Hailuo-2.3 / Hailuo-02 only, requires a first frame) |
| `prompt_optimizer` | bool, default `true` |

- `MiniMax-Hailuo-2.3-Fast` is image-to-video only (a first frame is required).
- `T2V-01` models accept no image input.

### Query: `GET /v1/query/video_generation?task_id=...`

`status`: `Preparing` -> `Queueing` -> `Processing` -> `Success` / `Fail`; on success take `file_id`.

### Download: `GET /v1/files/retrieve?file_id=...`

Returns `file.download_url`; GET that URL to save the mp4.

---

## C. Script mapping

| Capability | Command |
|---|---|
| H3 text-to-video | `mmx_video.py "prompt" -o out.mp4` |
| H3 image / first-last frame | `--image a.jpg [--last-frame b.jpg]` |
| H3 multimodal references | `--ref-image / --ref-video / --ref-audio` |
| Hailuo | `--model MiniMax-Hailuo-2.3 [--duration 10] [--resolution 1080P]` |
| Check a task | `--status <task_id>` |
| Resume + download | `--resume <task_id> -o out.mp4` |
| Estimate only | `--dry-run` |

## D. Prompting notes

- Structure: subject + action + environment + lighting + camera (shot size/motion) + style.
- H3 generates audio by default; `--no-audio` yields a silent video (output seconds are still billed).
- Legacy Hailuo understands camera commands such as `[Push in]`, `[Pull out]`,
  `[Truck left]`, `[Pedestal up]`, `[Orbit]`, `[Static shot]` - just put them in the prompt.
- For image-to-video, describe the **change/action**, not the static scene.
