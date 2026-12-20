---
name: explainroo
description: Make an explainer video (MP4) with a voice-over using explainroo. Narration is synthesized with MiniMax TTS through the project's minimax-media skill, then handed to explainroo as a recording; no Kokoro voice runtime is needed. Use when the user asks for an explainer, how-to, walkthrough, launch or tutorial video, an animated diagram with a voice-over, or a short for YouTube, Reels or TikTok.
---

# explainroo for coding agents

Run explainroo with `npx --yes explainroo`. `--yes` stops `npx` from waiting
on its install question. In a source checkout, run `node bin/explainroo.js`
instead. The command examples below shorten this to plain `explainroo`, so type
the full form when you run them. `npx` does not install an `explainroo`
command on `PATH`.

This page tells you how to make a video with explainroo.
The user gives you a topic, maybe with a length or a style. You write the words
and the pictures, and explainroo makes the video. A long docs topic has
sections, and `explainroo docs <topic> --sections` lists them. Print only the
one you need. When the user wants their own recording edited instead, read
`explainroo docs cut`.

## What explainroo does

explainroo turns two files into an MP4 video with narration. `script.md`
holds what the voice says. `scenes.js` draws what the viewer sees. Every
drawing can appear on a word the voice says. In this project the narration is
synthesized by MiniMax TTS through the `minimax-media` skill
(`scripts/mmx_tts.py`) and given to explainroo as a recording; Whisper notes
when each word is spoken. Chrome draws the frames, and ffmpeg makes the MP4
with music and sound effects. explainroo runs on this computer; only the
narration text leaves it, to MiniMax. The documentation for people is at
https://www.explainroo.com/docs/.

## The hard limits

Check these first, and tell the user before you make anything that
runs into one.

**Languages.** Set `language` in `video.json` to one of these codes. No other
language works yet, with any voice.

| Language | Code |
| --- | --- |
| English | `en` |
| Spanish, French, Italian, Brazilian Portuguese, Hindi | `es`, `fr`, `it`, `pt-br`, `hi` |
| Japanese, Mandarin Chinese | `ja`, `zh` |
| German | `de` |

In this project narration is a recording synthesized by MiniMax TTS, which
speaks all of these languages (use `--lang Chinese` for `zh`, `--lang English`
for `en`, or `--lang auto`). Kokoro's extra programs (`misaki`, `espeak-ng`)
are not needed. `explainroo docs languages` has the upstream details.

**Keys, money and data.** These services need a key or a sign-in. They run on
the user's own account, and only when you run a command that uses them.

| Service | Used for | Needs | Costs money | What it gets |
| --- | --- | --- | --- | --- |
| MiniMax TTS (`minimax-media` skill) | the narration, always, via `scripts/mmx_tts.py` | `MINIMAX_API_KEY` in the environment | yes, per character (CNY 3.50 / 10k billed chars for `speech-2.8-hd`) | the narration text |
| MiniMax images (`minimax-media` skill) | AI images when the user asks for them | `MINIMAX_API_KEY` | yes, per image | the image prompt |
| OpenRouter | explainroo's own AI images (`image`) and AI clips (`clip`) | one key for both, from `connect openrouter` | yes, per image and per second of clip | the prompt and any reference images, also for the company that runs the model |
| ElevenLabs, Cartesia | not used in this project for narration | - | - | - |
| Blotato (paid partner) | posting with `publish` | a key | yes, creating the key starts its paid plan | the video, its title and its text |
| A presenter service, none yet | AI presenters (`presenter`) | a key | yes | the narration of a scene |
| YouTube | posting with `publish` | a sign-in with the user's own Google client | no | the video, its title and its description |
| Buffer | posting with `publish` | a sign-in | no, on Buffer's free plan | the title, the text and a link to the video |

`mmx_tts.py` sends the narration text to api.minimax.cn with your key.
`connect`, `voices --provider` and `publish --dry-run` send only the key or
the sign-in to that service. When a post uses a link to the video, `publish`
and its dry run also ask that link for the size of its file. `clip --dry-run`
reads OpenRouter's public price list, without the prompt or a key. `services`
reads the same list when it lists clips, at most once a day. `share` will
upload the video and its title to explainroo.com, and sends nothing until that
service runs.
`capture` loads the page you name, and `formats add` clones the Git address
you name. Whisper's timing and speech-check models and the fonts download
once. Nothing of the user's goes along except the narration text sent to
MiniMax. Nothing else leaves the computer, and everything else in explainroo
is free.

## Before you start

You only need to clone explainroo to change explainroo itself. It needs
Node.js 20.11 or newer, ffmpeg, and Chrome or Chromium. Check the machine
with:

```bash
npx --yes explainroo doctor
```

`doctor` checks Node, ffmpeg and Chrome, and reports each part as `ready`,
`missing` with how to get it, or `not needed`. In this project narration is
synthesized by MiniMax TTS (see the next section), so the Kokoro voice
runtime, the Kokoro models, Python `misaki` and `espeak-ng` are **not**
needed. Do not run `doctor --fetch` for those voice parts; explainroo still
downloads Whisper's timing and speech-check models the first time `voice`
runs (about 330 MB). `doctor videos/<name>` checks what a project needs, and
before the project exists, `doctor --language zh` checks one language.
Commands that work on a video take the project folder first, and every
command accepts `--json`.

`npx --yes explainroo docs` prints this page, and
`npx --yes explainroo docs <topic>` prints a topic listed at the end.

`explainroo connect <service>` sets up a key or a sign-in. It tests it and
saves it in the settings folder, so every project can use it. Never print a
key or put it in a script, a commit or a log. `explainroo docs settings`
says where keys go and how explainroo finds them.

### Narration with MiniMax TTS (project override)

This project's narration comes from the **`minimax-media` skill**
(`.agents/skills/minimax-media/scripts/mmx_tts.py`), not from Kokoro,
ElevenLabs or Cartesia. The upstream docs (`explainroo docs voices`,
`docs languages`, `docs japanese-and-chinese`) still describe Kokoro and paid
voices; ignore those parts when making narration here.

- It needs `MINIMAX_API_KEY` in the environment (a pay-as-you-go `sk-api-...`
  key). If it is missing, the script fails fast with the key page URL; ask the
  user to export it and never write the key into a file, a commit or a log.
- Read the skill's `SKILL.md` and `references/audio.md` for the full flags,
  voices and response shape.
- Billing is per character: 1 Chinese character counts as 2, everything else
  as 1; `speech-2.8-hd` is CNY 3.50 / 10k billed chars and `speech-2.8-turbo`
  is CNY 2.00. Run `mmx_tts.py ... --dry-run` first and tell the user the
  estimate. A 60-90s Mandarin brief costs roughly CNY 0.21-0.32.
  Synthesizing the same script again is billed again.
- Defaults that work well for reports: `--voice presenter_female` (or
  `presenter_male`), `--lang Chinese` for `zh` videos and `--lang English`
  for `en`, and `--normalize basic` whenever the script has numbers, dates or
  percentages. `speech-2.8-hd` picks emotion automatically.
- MiniMax is a synchronous API: one call takes under 10,000 characters and
  returns the whole clip. Keep each call to a scene or a short script. Use
  MiniMax's own pause marker `<#0.4#>` in the text you send for pauses:
  explainroo's `[pause]`, `sentenceGap` and `paragraphGap` do **not** add
  silence to a recording.
- Put the audio under `assets/` and point `video.json` at it with the
  recording provider, either one file per scene:

  ```json
  "voice": { "provider": "recording", "src": "assets/narration/" }
  ```

  with `assets/narration/<scene-id>.mp3` (or `.wav`/`.m4a`/`.flac`/`.ogg`),
  or one take for the whole video:

  ```json
  "voice": { "provider": "recording", "src": "assets/narration.mp3" }
  ```

  One take is split into scenes using the words in `script.md`. Keep audio
  files inside `assets/`, with no `..` in the path.
- Build the TTS input from the spoken words of `script.md` only: drop
  explainroo-only syntax (`[#marker]`, `[pause]`) and use the spoken half of
  `{shown|spoken}`. Example per-scene call in this project:

  ```bash
  python3 .agents/skills/minimax-media/scripts/mmx_tts.py \
    -f build/narration/<scene-id>.txt \
    -o assets/narration/<scene-id>.mp3 \
    --voice presenter_female --lang Chinese --normalize basic
  ```

- After the audio is in place, run `explainroo voice videos/<name>` as usual.
  With a recording provider it computes word times with Whisper, splits one
  take into scenes and keeps captions and cues working. `check`, `words` and
  `render` work unchanged; if the speech check flags a word, fix it with
  `{shown|spoken}` in `script.md`. Changing `pace` or `speed` changes the
  recording's tempo without changing pitch.
- For AI images in this project, prefer the same skill's `mmx_image.py`
  (`python3 .agents/skills/minimax-media/scripts/mmx_image.py "..." -o
  assets/<name>.png --ratio 16:9`), then `s.image('assets/<name>.png', ...)`.
  `explainroo image` (OpenRouter) is the fallback only if the user prefers it.

## When to ask the user

Decide the normal things yourself, like the look, the length, the voice, the
layout and the wording. Ask only when you cannot go on without an answer.
When you ask, put everything you need in one message. Typical reasons to ask:

- The topic is unclear, or you need a fact you cannot check.
- The user chose AI images or clips and has no key or login for it, or
  `MINIMAX_API_KEY` is missing. For OpenRouter, YouTube, Buffer or Blotato run
  `explainroo connect <service>` (for example
  `explainroo connect openrouter`) and show the user what it prints. For
  MiniMax, point the user to the `minimax-media` skill's README on exporting
  `MINIMAX_API_KEY`, and never ask for the key in the chat.
- The user wants something explainroo cannot do, like video shot with a
  camera.

explainroo itself is free. In this project narration always costs a little
money because it is synthesized by MiniMax TTS; run `mmx_tts.py --dry-run`
and show the user the estimate before you synthesize. When the user asks for
other things that can use an outside service, run
`explainroo services <step> --json` and tell the user the options, free ones
first. Say which cost money and which are paid partners. Let the user choose.
Never pick a paid service for them and never call a partner the best. The
steps are `voice`, `timing`, `images`, `clips`, `presenters`, `music`,
`sharing` and `posting`. `publish` and `share` work as names for the last two.

When the user has already picked a service or given a budget, use it and
don't ask again. A budget for AI clips goes in `video.json` as
`"clipBudget": 0.40`. `clip` then stops before a clip that would go over it,
and it says how much is left. `clip` checks the price against the cap from
`--max-cost` or the budget before it buys. The final cost is known only after
the job, and it can come out a little higher.

`share` and `publish` are the only commands that upload a video, so run them
only when the user asks. Run `publish` with `--dry-run` first and show the
user the plan. Add `--yes` only after the user said yes. For a look at the
post in Buffer before it goes out, add `--draft`: it saves a draft there and
publishes nothing.

## From a brief to a finished video

1. **Learn the subject.** Read what the user points to, and write down the
   facts you will use. Never make up numbers, quotes or claims.
2. **Create the project** with
   `explainroo init videos/<name> --theme studio --size 16:9 --title "..."`.
   Pick the look for the audience, and the size for the platform
   (`explainroo docs sizes`). `init --format <name>` starts from a format,
   like `vertical-short` (`explainroo docs formats`).
   The video has a small "explainroo.com" watermark in a corner by default,
   and `"watermark": false` in `video.json` turns it off. With
   `"captions": "auto"`, vertical, 4:5 and square videos get captions, and a
   16:9 video gets none.
3. **Write `script.md`.** The narration comes first, because it sets the
   timing for everything else (`explainroo docs writing`). When the user
   asks for a length, set it in `video.json`, like `"targetSeconds": 40`.
   After `voice`, a shorter video gets longer holds at scene ends to
   reach it, and `voice` and `check` warn when it is over by more than 0.5 s.
   `explainroo set videos/<name> targetSeconds 40` writes one setting, and a
   dotted key like `sizes.shorts.pace` sets one of a single size.
4. **Make the narration and the voice timing.** Synthesize the narration with
   `mmx_tts.py` into `assets/narration/`, set `"voice": { "provider":
   "recording", "src": "assets/narration/" }` in `video.json`, then run
   `explainroo voice videos/<name>` so Whisper computes the word times. Fix a
   word the speech check did not confirm with `{shown|spoken}`, and run it
   again (`explainroo docs writing`). See "Narration with MiniMax TTS" above.
5. **Plan the pictures.** Decide what appears on each cue, what leaves and
   what stays in place (`explainroo docs pictures`).
   `explainroo words videos/<name>` lists each scene's spoken words and
   times.
6. **Make images**, if the video needs them and the user agrees. In this
   project use `minimax-media`'s `mmx_image.py` and put the files in
   `assets/` (`explainroo docs images` describes `s.image` and the card
   frames).
7. **Write `scenes.js`**, one function per scene, with each picture tied to a
   spoken word or a `[#marker]` (`explainroo docs scene-api`).
8. **Check** with `explainroo check videos/<name>`, and fix every error and
   every warning (`explainroo docs troubleshooting`).
9. **Look at the frames** with `explainroo still videos/<name>` and
   `explainroo sheet videos/<name>`. Open the images and judge them like a
   viewer would. For a platform's version, add `--platform tiktok` to
   `check`, `still`, `sheet`, `render` and `verify`.
10. **Make the video** with `explainroo render videos/<name>`. Make a draft
    with `--draft` only when you will watch it, because `still` and `sheet`
    are the cheap way to see frames. Check the file with
    `explainroo verify videos/<name>`. It checks the loudness, black frames
    and how clear the voice is, and its last line says whether it passed.
11. **Tell the user** where the video, its subtitles, chapters and cover are,
    how long it is, what `verify` said and what you could not check. To post
    it, read `explainroo docs publishing`.

## Topics

Read the topic of the step you are on. A long topic has sections:
`npx --yes explainroo docs <topic> --sections` lists them with their size, and
`npx --yes explainroo docs <topic> <section>` prints one, like
`npx --yes explainroo docs publishing buffer`. Print only the section you need.

| Topic | Read it when |
| --- | --- |
| `making-a-video` | you want each step above in full |
| `writing` | you write `script.md`: the style, the length and the script syntax |
| `pictures` | you plan the scenes, with four layouts to start from and how the camera moves |
| `scene-api` | you write `scenes.js`: everything a scene can draw, with its options |
| `troubleshooting` | a scene breaks, or before you write the first one |
| `voices` | you pick a voice - in this project read "Narration with MiniMax TTS" above and the `minimax-media` skill's `references/audio.md` instead; the upstream topic describes Kokoro and paid voices |
| `languages` | the video isn't in English, or comes in several languages - use the codes above and MiniMax `--lang` |
| `japanese-and-chinese` | the video is in Japanese or Mandarin Chinese - upstream Kokoro notes; here use MiniMax with `--lang Chinese` / `--lang Japanese` |
| `images` | the user wants AI images |
| `clips` | the user wants AI video clips |
| `music` | the user wants their own music, a sound file or original music from Soundroo |
| `sizes` | the video is for a platform: sizes, captions, pace and the watermark |
| `formats` | you use, install or publish a format |
| `short-video` | you make a Short, a TikTok or a Reel |
| `product-demos` | the user wants a demo of an app or a website, also one recorded with `explainroo record` |
| `presenters` | the user wants an AI presenter next to the product |
| `settings` | you change `video.json`, make a look of your own or set up a key |
| `commands` | you need a command or a flag that this page doesn't show |
| `publishing` | the user wants a package for a platform, a link or a post |
| `web-player` | the video goes on a website, in an iframe |
| `transparent-video` | the video goes over camera footage in a video editor |
| `cut` | the user wants to cut their own recording by its words |
| `connectors` | you add an outside service to explainroo |
| `contributing` | you change explainroo itself |
