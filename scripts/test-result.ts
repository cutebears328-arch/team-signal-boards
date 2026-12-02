export interface RunSummary {
  passed: number;
  failedFiles: string[];
  seconds: number;
  error?: string;
  reason?: string;
}

const MAX_ERROR_CHARS = 300;
const ANSI_ESCAPE = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);
const CONTROL_CHARS = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}-${String.fromCharCode(159)}]`,
  "g",
);

function oneLine(text: string): string {
  return clip(text.replace(/\s+/g, " ").trim(), MAX_ERROR_CHARS);
}

function plainLine(text: string): string {
  return oneLine(text.replace(ANSI_ESCAPE, "").replace(CONTROL_CHARS, " "));
}

export function resultLine(summary: RunSummary): string {
  const failed = summary.failedFiles.length;
  const ok = failed === 0 && !summary.error && summary.passed > 0;
  const fields: Record<string, unknown> = {
    passed: summary.passed,
    failed,
    failed_files: summary.failedFiles,
    seconds: Math.round(summary.seconds * 10) / 10,
  };
  if (summary.error) fields.error = oneLine(summary.error);
  const reason = ok ? "" : plainLine(summary.reason ?? "");
  if (reason) fields.reason = reason;
  return `RESULT: ${ok ? "PASS" : "FAIL"} ${JSON.stringify(fields)}`;
}

const MAX_REASON_LINES = 5;
const MAX_REASON_CHARS = 400;
const TEST_FAILED = /^❌ .+ FAILED$/;
const REASON_START = /^(Error: |error: |[A-Z]\w*Error: )/;
const REASON_END =
  /^(Call log:|📸 |🔍 |at |error: |matcherResult|Bun v|\d+ \|( |$)|Accessibility tree of )/;
const SIGN_IN_NOTE =
  /^The browser launch or (test sign-in|the first page load) failed/;
const SELECTOR_NOTE = /^🔎 Selector failed: /;
const DEPLOYED_NOTE = /^🌐 The test left this build /;
const NEAR_NOTE = /^💡 /;
const MAX_DEPLOYED_REASON_CHARS = 170;
const MAX_NEAR_REASON_CHARS = 170;

export function shortDeployedNote(note: string): string {
  const page = / for (https?:\/\/[^/\s,]+)/.exec(note)?.[1] ?? "a deployed app";
  const path = /helper\.goto\("([^"]*)"\)/.exec(note)?.[1] ?? "/";
  const signIn = note.includes("refused this test browser")
    ? " (it refused this test browser)"
    : note.includes("not signed in")
      ? " (not signed in there)"
      : "";
  return clip(
    `Test opened deployed app ${page}${signIn}, not this build; use helper.goto("${path}")`,
    MAX_DEPLOYED_REASON_CHARS,
  );
}

export class FailureReason {
  private lines: string[] = [];
  private selectorNote?: string;
  private deployedNote?: string;
  private nearNote?: string;
  private capturing = false;
  private done = false;
  private sawFailed = false;
  private limit = MAX_REASON_LINES;
  private partial = "";

  feed(chunk: string): void {
    const lines = (this.partial + chunk).split("\n");
    this.partial = lines.pop() ?? "";
    for (const line of lines) this.add(line);
  }

  flush(): void {
    const rest = this.partial;
    this.partial = "";
    this.add(rest);
  }

  add(raw: string): void {
    const line = raw.trim();
    if (!line) return;
    if (DEPLOYED_NOTE.test(line)) {
      this.deployedNote ??= line.replace(/^🌐 /, "");
      if (this.capturing) this.stop();
      return;
    }
    if (NEAR_NOTE.test(line)) {
      this.nearNote ??= line.replace(NEAR_NOTE, "");
      if (this.capturing) this.stop();
      return;
    }
    if (TEST_FAILED.test(line)) {
      if (!this.sawFailed) {
        this.sawFailed = true;
        this.lines = [];
        this.capturing = false;
        this.done = false;
      }
      return;
    }
    if (SELECTOR_NOTE.test(line)) {
      if (this.done || this.capturing) {
        this.selectorNote ??= line;
        if (this.capturing) this.stop();
      } else {
        this.start(line, 2);
      }
      return;
    }
    if (this.capturing) {
      if (SIGN_IN_NOTE.test(line)) {
        this.lines.push(line);
        this.stop();
      } else if (REASON_END.test(line)) {
        this.stop();
      } else {
        this.lines.push(line);
        if (this.lines.length >= this.limit) this.stop();
      }
      return;
    }
    if (!this.done && REASON_START.test(line))
      this.start(line, MAX_REASON_LINES);
  }

  text(exitCode: number): string {
    const error = this.error(exitCode);
    if (this.deployedNote) {
      return clip(
        `${shortDeployedNote(this.deployedNote)} · ${error}`,
        MAX_REASON_CHARS,
      );
    }
    return this.nearNote
      ? clip(
          `${clip(this.nearNote, MAX_NEAR_REASON_CHARS)} · ${error}`,
          MAX_REASON_CHARS,
        )
      : clip(error, MAX_REASON_CHARS);
  }

  summary(file: string, exitCode: number): string[] {
    const error = clip(this.error(exitCode), MAX_REASON_CHARS);
    const text = this.deployedNote
      ? `${clip(this.deployedNote, MAX_REASON_CHARS)} · ${error}`
      : error;
    const line = `❌ FAILED ${file}: ${text}`;
    return [
      line,
      ...(this.selectorNote
        ? [
            `   ${clip(this.selectorNote, MAX_REASON_CHARS)} (accessibility tree above)`,
          ]
        : []),
      ...(this.nearNote && !this.deployedNote
        ? [`   💡 ${clip(this.nearNote, MAX_REASON_CHARS)}`]
        : []),
    ];
  }

  opensDeployedApp(): boolean {
    return this.deployedNote !== undefined;
  }

  private error(exitCode: number): string {
    return this.lines.length
      ? this.lines.join(" · ")
      : `exit code ${exitCode} and no error line; read this file's output above`;
  }

  private start(line: string, limit: number): void {
    this.lines = [line];
    this.limit = limit;
    this.capturing = true;
  }

  private stop(): void {
    this.capturing = false;
    this.done = true;
  }
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}
