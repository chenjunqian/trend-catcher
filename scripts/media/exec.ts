export interface CaptureResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export async function runCapture(
  cmd: string[],
  timeoutMs = 120000,
  options: { cwd?: string; env?: Record<string, string | undefined> } = {}
): Promise<CaptureResult> {
  let timedOut = false;
  const proc = Bun.spawn(cmd, {
    cwd: options.cwd ?? process.cwd(),
    stdout: "pipe",
    stderr: "pipe",
    env: options.env ?? process.env,
  });
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);

  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  clearTimeout(timer);
  return { code, stdout, stderr, timedOut };
}

export async function probeDuration(file: string): Promise<number | null> {
  const result = await runCapture(
    [
      "ffprobe",
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      file,
    ],
    60000
  );
  if (result.code !== 0) return null;
  const parsed = Number(result.stdout.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
