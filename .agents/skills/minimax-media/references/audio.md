# Speech / TTS reference (`/v1/t2a_v2`)

Base URL: `https://api.minimax.cn`. Auth: `Authorization: Bearer <sk-api-key>`.
Synchronous request: text goes in, the whole clip comes back once (no polling).

## Models

| Model | Notes | CNY per 10k billed chars |
|---|---|---|
| `speech-2.8-hd` | newest HD, automatic emotion, default | 3.50 |
| `speech-2.8-turbo` | fast and cheaper | 2.00 |
| `speech-2.6-hd` | previous HD, manual emotion (incl. `whisper`) | 3.50 |
| `speech-2.6-turbo` | previous fast | 2.00 |
| `speech-02-hd` / `speech-02-turbo` | older generation | 3.50 / 2.00 |
| `speech-01-hd` / `speech-01-turbo` | oldest, still served | 3.50 / 2.00 |

## Request fields

| Field | Default | Notes |
|---|---|---|
| `model` | `speech-2.8-hd` | see table above |
| `text` | required | under 10,000 chars; newline separates paragraphs; `<#1.5#>` inserts a pause (0.01–99.99s, no two pauses back to back) |
| `stream` | `false` | the script is sync only |
| `voice_setting.voice_id` | `male-qn-qingse` | system / cloned / designed voice id |
| `voice_setting.speed` | `1.0` | `0.5`–`2.0` |
| `voice_setting.vol` | `1.0` | `(0, 10]` |
| `voice_setting.pitch` | `0` | `-12`–`12` |
| `voice_setting.emotion` | model picks | `happy`, `sad`, `angry`, `fearful`, `disgusted`, `surprised`, `calm`, `fluent`, `whisper`; `whisper` is **not** supported by speech-2.8 |
| `audio_setting.format` | `mp3` | `mp3`, `wav` (non-stream only), `flac`, `opus`, `pcm`, ... |
| `audio_setting.sample_rate` | `32000` | 8000 / 16000 / 22050 / 24000 / 32000 / 44100 |
| `audio_setting.bitrate` | `128000` | mp3 only: 32000 / 64000 / 128000 / 256000 |
| `audio_setting.channel` | `1` | 1 mono, 2 stereo |
| `language_boost` | `auto` | `Chinese`, `Chinese,Yue`, `English`, `Japanese`, ... or `auto` |
| `text_normalization_mode` | off | `basic` (fast rules) or `quality` (LLM + rules; non-stream and speech-2.8 / 2.6 only). Improves reading of numbers, dates, units |
| `pronunciation_dict.tone` | - | list of `"text/read"` rules, e.g. `"处理/(chu3)(li3)"` or `"危险/dangerous"` |
| `subtitle_enable` | `false` | returns `data.subtitle_file`, a JSON file URL valid for 24 hours |
| `subtitle_type` | `sentence` | `sentence` or `word` (non-stream) |
| `output_format` | `hex` | `hex` or `url` (non-stream); the script always uses `hex` so nothing depends on a temporary URL |
| `aigc_watermark` | `false` | adds an AIGC rhythm marker at the end of the clip |

`speech-2.8-*` also reads built-in vocal tags written straight into the text, e.g.
`(laughs)`, `(sighs)`, `(breath)`.

## Response shape

```json
{
  "data": { "audio": "<hex encoded audio>", "status": 2, "subtitle_file": "https://..." },
  "extra_info": {
    "audio_length": 9900,
    "audio_sample_rate": 32000,
    "audio_size": 160323,
    "bitrate": 128000,
    "word_count": 52,
    "usage_characters": 26,
    "audio_format": "mp3"
  },
  "trace_id": "01b8bf...",
  "base_resp": { "status_code": 0, "status_msg": "success" }
}
```

- `data` can be `null` on failure; the script turns that into an error instead of crashing.
- `data.status`: `1` synthesizing, `2` finished (sync responses are normally `2`).
- `extra_info.usage_characters` is the billed character count; `word_count` is only
  informational. Cost = `usage_characters / 10000 * price`.
- Billing rule: **one Chinese character = 2 characters**; letters, punctuation, spaces and
  newlines = 1 each.

## Common voice ids

| Voice id | Style |
|---|---|
| `presenter_male` / `presenter_female` | news presenter |
| `audiobook_male_1` / `audiobook_female_1` | audiobook narrator |
| `male-qn-qingse` | male, young, gentle (default) |
| `male-qn-jingying` | male, authoritative |
| `female-shaonv` | female, young, bright |
| `female-yujie` | female, mature, elegant |
| `female-chengshu` | female, sophisticated |
| `Chinese (Mandarin)_Radio_Host` | Mandarin radio host |
| `English_Graceful_Lady` | English female |
| `English_Persuasive_Man` | English male |

The full list lives on the platform's system voice page; any id can be passed with
`--voice`.

## Limits and caveats

- One sync call handles under 10,000 characters; MiniMax recommends streaming above 3,000.
  Split long copy into scenes/sentences and synthesize each piece.
- `wav` output only works with non-streaming requests (which is what the script uses).
- `bitrate` only affects mp3.
- `whisper` emotion is speech-2.6 / earlier only.
- No voice cloning, voice design or music endpoints are covered by this skill.

## Script usage

```bash
python3 scripts/mmx_tts.py "你好，这是语音合成测试。" -o hi.mp3
python3 scripts/mmx_tts.py -f script.txt -o narration.wav --voice presenter_female --subtitle --json
python3 scripts/mmx_tts.py "Hello" -o out.mp3 --dry-run      # body + billable chars + CNY estimate
```
