export const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface CliOptions {
  once: boolean;
  help: boolean;
  type: "daily" | "weekly";
  date?: string;
  lang: "all" | "zh" | "en";
  force: boolean;
  keep: boolean;
  waitSeconds: number;
  timeoutMs: number;
}

export interface MediaKeys {
  video: string;
  poster: string;
  captions: string;
}

export function toCstParts(nowMs: number) {
  const d = new Date(nowMs + CST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    dayOfWeek: d.getUTCDay(),
  };
}

export function formatCstDate(nowMs: number): string {
  const p = toCstParts(nowMs);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function formatCstTimestamp(nowMs: number): string {
  const p = toCstParts(nowMs);
  const date = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  const time = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}:${String(p.second).padStart(2, "0")}`;
  return `${date} ${time} CST`;
}

export function formatLogLine(message: string, nowMs: number): string {
  return `[${formatCstTimestamp(nowMs)}] ${message}`;
}

export function getNextScheduledRunMs(nowMs: number, hour = 8, minute = 15): number {
  const p = toCstParts(nowMs);
  let target = Date.UTC(p.year, p.month - 1, p.day, hour - 8, minute, 0);
  if (target <= nowMs) target += 24 * 60 * 60 * 1000;
  return target;
}

export function getOffPeakDeadlineMs(nowMs: number, hour = 8, minute = 52): number | null {
  const p = toCstParts(nowMs);
  if (p.dayOfWeek === 0 || p.dayOfWeek === 6) return null;
  return Date.UTC(p.year, p.month - 1, p.day, hour - 8, minute, 0);
}

export function isDeepSeekPeak(nowMs: number): boolean {
  const p = toCstParts(nowMs);
  if (p.dayOfWeek === 0 || p.dayOfWeek === 6) return false;
  const minutes = p.hour * 60 + p.minute;
  return (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60);
}

export function getCstWeekStartMonday(nowMs: number): string {
  const p = toCstParts(nowMs);
  const daysSinceMonday = p.dayOfWeek === 0 ? 6 : p.dayOfWeek - 1;
  return formatCstDate(nowMs - daysSinceMonday * 24 * 60 * 60 * 1000);
}

export interface TimelineEntry {
  type: string;
  display_date: string;
  created_at?: number;
}

export function pickLatestReportDate(items: TimelineEntry[], type: "daily" | "weekly"): string | null {
  const matches = items.filter(
    (item) => item.type === type && typeof item.display_date === "string" && item.display_date.length > 0
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) => {
    const byCreated = (b.created_at ?? 0) - (a.created_at ?? 0);
    if (byCreated !== 0) return byCreated;
    return b.display_date.localeCompare(a.display_date);
  });
  return matches[0].display_date;
}

export function getLatestWeeklyWeekStart(nowMs: number): string {
  const p = toCstParts(nowMs);
  const daysSinceSunday = p.dayOfWeek;
  const sundayMs = nowMs - daysSinceSunday * 24 * 60 * 60 * 1000;
  return formatCstDate(sundayMs - 6 * 24 * 60 * 60 * 1000);
}

export function mediaKeys(type: "daily" | "weekly", date: string, lang: string): MediaKeys {
  const prefix = `media/${type}/${date}/${lang}`;
  return {
    video: `${prefix}/video.mp4`,
    poster: `${prefix}/poster.jpg`,
    captions: `${prefix}/captions.vtt`,
  };
}

export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) result[key] = value;
  }
  return result;
}

export function extractShellExport(content: string, name: string): string | null {
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${name}=(.+)$`, "m");
  const match = content.match(pattern);
  if (!match) return null;
  let value = match[1].trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return value || null;
}

export function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    once: false,
    help: false,
    type: "daily",
    lang: "all",
    force: false,
    keep: false,
    waitSeconds: 900,
    timeoutMs: 20 * 60 * 1000,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--once") opts.once = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--force") opts.force = true;
    else if (arg === "--keep") opts.keep = true;
    else if (arg === "--type") {
      const value = argv[++i];
      if (value !== "daily" && value !== "weekly") throw new Error("--type must be daily or weekly");
      opts.type = value;
    } else if (arg === "--date") {
      const value = argv[++i];
      if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("--date must be YYYY-MM-DD");
      opts.date = value;
    } else if (arg === "--lang") {
      const value = argv[++i];
      if (value !== "all" && value !== "zh" && value !== "en") throw new Error("--lang must be all, zh or en");
      opts.lang = value;
    } else if (arg === "--wait-seconds") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value < 0) throw new Error("--wait-seconds must be a non-negative number");
      opts.waitSeconds = value;
    } else if (arg === "--timeout-minutes") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value <= 0) throw new Error("--timeout-minutes must be > 0");
      opts.timeoutMs = Math.round(value * 60 * 1000);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

export function buildVideoPrompt(params: {
  type: "daily" | "weekly";
  date: string;
  lang: "zh" | "en";
  workdir: string;
  reportFile: string;
}): string {
  const { type, date, lang, workdir, reportFile } = params;
  const languageName = lang === "zh" ? "中文（普通话）" : "English";
  const videoProject = `${workdir}/video`;
  const outDir = `${workdir}/out`;
  const duration = type === "daily" ? "60-90 秒" : "90-120 秒";
  const voice = lang === "zh" ? "presenter_female" : "presenter_male";
  const langBoost = lang === "zh" ? "Chinese" : "English";
  const scenes = type === "daily" ? "3-4 个 scene" : "4-6 个 scene";
  const title = type === "daily" ? `Trend Catcher 日报 ${date}` : `Trend Catcher 周报 ${date}`;

  return `/skill:explainroo 为 Trend Catcher 的${type === "daily" ? "日报" : "周报"} ${date} 生成一条 ${lang} 视频。只负责在指定工作目录内制作并渲染视频；不要上传 R2，不要调用 /internal/media/callback，不要修改 ${workdir} 以外的任何文件，不要执行 git 命令。

输入文件：${reportFile}（JSON，包含 summary.full_report_en、summary.full_report_zh、summary.site_summaries）
工作目录：${workdir}
视频项目目录：${videoProject}
最终输出目录：${outDir}（必须产出 video.mp4、video.vtt、video.cover.jpg）

硬性要求：
1. 语言：${languageName}；explainroo 项目使用 language=${lang}。
2. 规格：16:9 且 1280x720（1K），水印关闭。创建项目用：
   cd ${workdir} && npx --yes explainroo init video --theme editorial --size 1280x720 --language ${lang} --title "${title}"
   确保 video.json 里 "watermark": false（可用 npx --yes explainroo set video watermark false），并设置 "targetSeconds"（目标时长 ${duration}）。渲染时不要传 --size 或 --no-watermark，使用 --out ${outDir}/video.mp4 强制输出路径。
3. 内容：只能使用 ${reportFile} 中的事实、数字、项目名与链接，严禁编造。面向独立开发者，突出当日/当周最值得关注的产品、开源项目与搜索趋势。画面文字用 ${languageName}，结构建议 ${scenes}。
4. 配音：必须按 explainroo SKILL.md 的 "Narration with MiniMax TTS" 章节，使用项目 skill .agents/skills/minimax-media/scripts/mmx_tts.py（环境变量 MINIMAX_API_KEY 已配置）生成录音，不要使用 Kokoro、ElevenLabs、Cartesia 或 explainroo 自带付费 voice。
   - 每个 scene 生成一个音频：${videoProject}/assets/narration/<scene-id>.mp3，然后在 video.json 设置：
     "voice": { "provider": "recording", "src": "assets/narration/" }
   - 生成前可先用 mmx_tts.py --dry-run 查看字符数与估算费用；建议参数：--voice ${voice} --lang ${langBoost} --normalize basic --format mp3（模型 speech-2.8-hd）。
   - script.md 只保留 explainroo 的口播文本；发送给 mmx_tts.py 的文本去掉 [#marker]、[pause]，{shown|spoken} 只取 spoken 部分；需要停顿时在 TTS 输入里用 <#0.4#>，不要依赖 explainroo 的 [pause] 给 recording 加静音。
5. 画面：只用代码绘图、文本、形状、图标和简单图表；本次不要生成图片，不要调用 explainroo image 或 mmx_image.py。
6. 流程：完整遵循 explainroo skill：voice → check（修复所有 error 和 warning）→ still / sheet 并用 read 工具查看图片、至少检查一轮画面与排版 → render --out ${outDir}/video.mp4 → verify。最终 verify 必须是 passed 或 passed with warnings。
7. 完成后确认 ${outDir}/video.mp4、${outDir}/video.vtt、${outDir}/video.cover.jpg 存在且非空。最后只输出一行 JSON：{"ok":true,"video":"${outDir}/video.mp4","poster":"${outDir}/video.cover.jpg","captions":"${outDir}/video.vtt","durationSeconds":N}`;
}
