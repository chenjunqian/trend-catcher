import { homedir } from "node:os";
import { resolve } from "node:path";

export const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface CliOptions {
  once: boolean;
  scheduled: boolean;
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

export function getOffPeakDeadlineMs(nowMs: number, hour = 8, minute = 52): number | null {
  const p = toCstParts(nowMs);
  if (p.dayOfWeek === 0 || p.dayOfWeek === 6) return null;
  return Date.UTC(p.year, p.month - 1, p.day, hour - 8, minute, 0);
}

export function getScheduledRunDeadlineMs(nowMs: number, hour = 8, minute = 52): number | null {
  const deadlineMs = getOffPeakDeadlineMs(nowMs, hour, minute);
  return deadlineMs !== null && deadlineMs > nowMs ? deadlineMs : null;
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
    scheduled: false,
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
    else if (arg === "--scheduled") opts.scheduled = true;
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

export interface BuildVideoPromptParams {
  type: "daily" | "weekly";
  date: string;
  lang: "zh" | "en";
  workdir: string;
  reportFile: string;
  imagesManifestFile?: string;
}

export function narratorVoice(lang: "zh" | "en"): string {
  return lang === "zh" ? "female-shaonv" : "English_Graceful_Lady";
}

export function buildVideoPrompt(params: BuildVideoPromptParams): string {
  return buildHyperframesVideoPrompt(params);
}

export function buildDshArgs(prompt: string, patchFiles: string[]): string[] {
  return [
    "--profile",
    "headless",
    ...patchFiles.flatMap((patchFile) => ["--patch", patchFile]),
    "--permission-mode",
    "danger-full-access",
    "--approval-policy",
    "never",
    prompt,
  ];
}

export function resolveDshProfilePatchPath(
  env: Record<string, string | undefined> = process.env,
  homeDir: string = homedir()
): string {
  const dshHome = env.DSH_HOME || resolve(homeDir, ".dsh");
  const profile = env.DSH_PROFILE || "web";
  return resolve(dshHome, "profiles", profile, "cordis.patch.yml");
}

export interface RetryOptions {
  attempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  isSuccess: (result: T) => boolean,
  options: RetryOptions = {}
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const delayMs = Math.max(0, options.delayMs ?? 2000);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let result!: T;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    result = await operation(attempt);
    if (isSuccess(result) || attempt === attempts) return result;
    await sleep(delayMs * attempt);
  }
  return result;
}

function buildHyperframesVideoPrompt(params: BuildVideoPromptParams): string {
  const { type, date, lang, workdir, reportFile } = params;
  const languageName = lang === "zh" ? "中文（普通话）" : "English";
  const videoProject = `${workdir}/video`;
  const outDir = `${workdir}/out`;
  const imagesManifestFile = params.imagesManifestFile ?? `${workdir}/source-images/manifest.json`;
  const duration = type === "daily" ? "60-90 秒" : "90-120 秒";
  const voice = narratorVoice(lang);
  const langBoost = lang === "zh" ? "Chinese" : "English";
  const scenes = type === "daily" ? "3-4 个场景" : "4-6 个场景";
  const fontHint =
    lang === "zh"
      ? "中文使用本机已安装的 Noto Sans CJK SC：在样式中声明 '@font-face { font-family: 'Noto Sans CJK SC'; src: local('Noto Sans CJK SC'); }'（本地渲染可接受 font_face_local_only 警告），不要引用远程字体。"
      : "英文优先使用 HyperFrames 内置字体；不要引用远程字体。";

  return `/hyperframes 为 Trend Catcher 的${type === "daily" ? "日报" : "周报"} ${date} 生成一条 ${lang} 视频。只负责在指定工作目录内制作并渲染视频；不要上传 R2，不要调用 /internal/media/callback，不要修改 ${workdir} 以外的任何文件，不要执行 git 命令。

输入文件：${reportFile}（JSON，包含 summary.full_report_en、summary.full_report_zh、summary.site_summaries）
图片清单：${imagesManifestFile}（可能不存在或无图片；若存在，images[].path 是已下载到本地的真实项目/文章图片，含 title、sourcePage、sourceUrl）
工作目录：${workdir}
视频项目目录：${videoProject}
最终输出目录：${outDir}（必须产出 video.mp4、video.vtt、video.cover.jpg）

硬性要求：
1. 工具与自动化：先运行 'npx --yes hyperframes telemetry disable'。完整按 hyperframes skill 的合同与工作流执行，但全程无人值守：不要询问用户、不要选择 storyline、不要打开或等待 preview、不要运行 preview --background、不要执行 npx hyperframes events、不要 auth login / share / publish / cloud，不要调用任何付费 HeyGen / Pro / 第三方媒体服务，不生成或添加音乐和音效。只使用本地渲染。
2. 语言：${languageName}；所有旁白与画面文字用 ${languageName}。
3. 规格：16:9 且精确 1280x720、30fps。HyperFrames 项目（index.html 和各 scene root）必须设置 data-width="1280" data-height="720"；目标时长 ${duration}。可用 'npx --yes hyperframes init video --skip-skills --skill=hyperframes --non-interactive' 初始化，然后按 1280x720 调整所有 composition 尺寸；渲染时不要传 --resolution（否则会被放大）。
4. 内容：只能使用 ${reportFile} 中的事实、数字、项目名与链接，严禁编造。面向独立开发者，突出当日/当周最值得关注的产品、开源项目与搜索趋势；结构建议 ${scenes}，不要做成纯文字幻灯片。
5. 配音：使用项目 skill .agents/skills/minimax-media/scripts/mmx_tts.py（环境变量 MINIMAX_API_KEY 已配置），模型 speech-2.8-hd，要求甜美/清亮女声：--voice ${voice} --lang ${langBoost} --normalize basic --format mp3 --subtitle；不要使用 Kokoro、ElevenLabs、Cartesia、HeyGen 语音或 hyperframes tts / media-use generate。
   - 每个 scene 生成一个音频到 ${videoProject}/assets/narration/<scene-id>.mp3，并用 --subtitle 同时得到 <scene-id>.subtitles.json 的时间戳；发送给 mmx_tts.py 的文本只保留口播文本，需要停顿时用 <#0.4#>。
   - 生成前可先 --dry-run 估算费用；音频必须放在项目 assets/ 内并作为 <audio> clip 接入时间轴，每个 <audio> 必须有 id。
6. 画面与图片：优先使用图片清单中的真实图片（最多选 4 张，给视频重点讲述的项目/内容配图）。把选中的本地图片复制到 ${videoProject}/assets/images/，在 HTML 中用相对路径 'assets/images/...' 引用；禁止在 composition 里使用 http(s) 图片地址或任何运行时网络请求。图片卡片旁标注项目名/来源域名，保持 16:9 版式和可读性，不拉伸、不遮挡。
   - 如果某个重点内容缺少可用图片，或清单为空/下载失败：用代码生成 3D 模型或程序化图形/动画作为替代（例如 CSS 3D、Canvas/WebGL、Three.js 等本地确定性绘制，按 hyperframes 的 hf-seek 协议或 GSAP 时间轴从时间推导画面），不要退回纯文字堆叠；禁止 AI 生图、mmx_image.py 或任何远程素材服务；除 HyperFrames 内置或自动本地化的 GSAP 等库外，不要加载其他远程脚本/字体/模型。
   - 字体：${fontHint}
   - 画面文字字号克制：正文/标签约 22-32px、标题约 48-72px（按 1280x720）；不要烧录字幕，字幕由站点读取 VTT 显示。
7. 字幕与封面：
   - 用各 scene 的 MiniMax subtitles.json 按 scene 时间轴的累计偏移合并生成合法的 ${outDir}/video.vtt（WEBVTT，分句清晰）；如时间戳不可用，可改用本地 'npx --yes hyperframes transcribe'（不要用 heygen 引擎）导出 VTT。
   - 用 'npx --yes hyperframes snapshot' 在标题/主画面处截取一帧，再用 ffmpeg 转成 ${outDir}/video.cover.jpg（非空）。
8. 流程：遵循 hyperframes skill：编写 index.html + compositions/*.html + assets/ → 'npx --yes hyperframes check --json' 修复所有 error 并权衡 warning → 'npx --yes hyperframes snapshot --review' 并用 read_image 工具查看图片，至少检查一轮画面/排版/图片清晰度 → 'npx --yes hyperframes render ${videoProject} --output ${outDir}/video.mp4'。渲染后用 ffprobe 确认宽高为 1280x720，确认 ${outDir}/video.vtt 与 ${outDir}/video.cover.jpg 存在且非空；可运行 'npx --yes hyperframes audio ${outDir}/video.mp4 --json' 确认有旁白声音。
9. 完成标准：${outDir}/video.mp4、${outDir}/video.vtt、${outDir}/video.cover.jpg 都存在且非空，check 无 error。最后只输出一行 JSON：{"ok":true,"video":"${outDir}/video.mp4","poster":"${outDir}/video.cover.jpg","captions":"${outDir}/video.vtt","durationSeconds":N}`;
}
