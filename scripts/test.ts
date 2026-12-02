import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  noteIgnoredAppUrl,
  PreviewStartError,
  startPreviewServer,
} from "./preview-server";
import { FailureReason, resultLine } from "./test-result";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, "..");

const MISSING_BROWSER_MARKER = "Executable doesn't exist";
const MAX_RERUN_SECONDS = 60;
const MIN_RERUN_LIMIT_SECONDS = 10;
const RERUN_STAGE = "rerunning a failed file alone";
const SELECTOR_HELP = join(__dirname, "selector-help.ts");

const visitDir = mkdtempSync(join(tmpdir(), "viktor-test-visits-"));
process.on("exit", () => rmSync(visitDir, { recursive: true, force: true }));
let runs = 0;

const startedAt = performance.now();
const testFiles = process.argv.slice(2);
const finished: TestResult[] = [];
let reported = false;
let stage = "checking the Playwright browser";

function firstFailureReason(failed: TestResult[]): string | undefined {
  const first = failed[0];
  if (!first) return undefined;
  const prefix =
    first.passedAlone === undefined
      ? ""
      : first.passedAlone
        ? "Passed when rerun alone · "
        : "Failed again when rerun alone · ";
  return `${prefix}${first.reason.text(first.exitCode)}`;
}

function aloneNote(result: TestResult): string | undefined {
  if (result.passedAlone === undefined) return undefined;
  return result.passedAlone
    ? "   🔁 Passed when rerun alone: files run together share one test user and database, so another file's records can change what this one sees; give each file its own records or run them one at a time."
    : "   🔁 Failed again when rerun alone";
}

function reportResult(error?: string, reason?: string): void {
  if (reported) return;
  reported = true;
  const done = new Set(finished.map(result => result.file));
  const failed = finished.filter(result => result.exitCode !== 0);
  console.error(
    resultLine({
      passed: finished.length - failed.length,
      failedFiles: [
        ...failed.map(result => result.file),
        ...testFiles.filter(file => !done.has(file)),
      ],
      seconds: (performance.now() - startedAt) / 1000,
      error,
      reason: firstFailureReason(failed) ?? reason,
    }),
  );
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    const done = new Set(finished.map(result => result.file));
    const running = testFiles.filter(file => !done.has(file));
    reportResult(
      finished.length < testFiles.length
        ? `interrupted by ${signal} before every test finished`
        : stage === RERUN_STAGE
          ? `interrupted by ${signal} while rerunning a failed file alone`
          : undefined,
      `interrupted by ${signal} while ${stage}${running.length ? `; not finished: ${running.join(", ")}` : ""}`,
    );
    process.kill(process.pid, signal);
  });
}

async function browserLaunchError(): Promise<string | null> {
  const { chromium } = await import("playwright");
  try {
    const browser = await chromium.launch();
    await browser.close();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

// The sandbox does not always hold the browser build this project's pinned
// Playwright launches, so install it with the project's own Playwright CLI
// (a bare `bunx playwright` outside the project fetches a different build).
async function ensurePlaywrightBrowser(): Promise<BrowserFailure | null> {
  const launchError = await browserLaunchError();
  if (!launchError?.includes(MISSING_BROWSER_MARKER)) return null;

  console.log("📦 Installing the Playwright browser this project needs...");
  const exitCode = await new Promise<number>(done => {
    const install = spawn(
      join(projectRoot, "node_modules", ".bin", "playwright"),
      ["install", "chromium-headless-shell"],
      { cwd: projectRoot, stdio: "inherit" },
    );
    install.on("close", code => done(code ?? 1));
    install.on("error", () => done(1));
  });
  if (exitCode === 0) return null;
  console.error(
    "❌ Playwright browser install failed. Run `bunx playwright install chromium-headless-shell` in the project folder, then re-run the test.",
  );
  return {
    error: "the Playwright browser install failed",
    reason: `the Playwright browser install failed (exit ${exitCode}); the browser launch said: ${launchError.split("\n")[0]}`,
  };
}

interface BrowserFailure {
  error: string;
  reason: string;
}

interface TestResult {
  file: string;
  exitCode: number;
  seconds: number;
  reason: FailureReason;
  passedAlone?: boolean;
  stopped?: boolean;
  visitedDeployedApp?: boolean;
}

function getTestLabel(testFile: string): string {
  const name = testFile.replace(/^scripts\//, "").replace(/\.ts$/, "");
  return name.length > 20 ? `${name.slice(0, 17)}...` : name.padEnd(20);
}

async function runTest(
  testFile: string,
  appUrl: string,
  limitSeconds?: number,
): Promise<TestResult> {
  return new Promise(resolve => {
    const testPath = testFile.startsWith("/")
      ? testFile
      : join(projectRoot, testFile);

    const label = getTestLabel(testFile);
    const reason = new FailureReason();
    const testStartedAt = performance.now();
    const seconds = () => (performance.now() - testStartedAt) / 1000;
    const visitLog = join(visitDir, `${++runs}.log`);
    console.log(`🧪 [${label}] Starting`);

    // --no-orphans: a crashed test cannot leave Playwright's Chromium behind.
    const test = spawn(
      "bun",
      ["--no-orphans", "run", "--preload", SELECTOR_HELP, "--bun", testPath],
      {
        cwd: projectRoot,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          APP_URL: appUrl,
          VIKTOR_TEST_DEPLOYED_LOG: visitLog,
        },
      },
    );

    test.stdout?.on("data", (data: Buffer) => {
      const lines = data.toString().split("\n");
      for (const line of lines) {
        if (line.trim()) {
          console.log(`[${label}] ${line}`);
        }
      }
    });

    test.stderr?.on("data", (data: Buffer) => {
      const text = data.toString();
      reason.feed(text);
      const lines = text.split("\n");
      for (const line of lines) {
        if (line.trim()) {
          console.error(`[${label}] ${line}`);
        }
      }
    });

    let stopped = false;
    const limit =
      limitSeconds === undefined
        ? undefined
        : setTimeout(() => {
            stopped = true;
            test.kill("SIGKILL");
          }, limitSeconds * 1000);

    test.on("close", code => {
      clearTimeout(limit);
      reason.flush();
      resolve({
        file: testFile,
        exitCode: code ?? 1,
        seconds: seconds(),
        reason,
        stopped,
        visitedDeployedApp: existsSync(visitLog),
      });
    });

    test.on("error", err => {
      console.error(`[${label}] Failed to run:`, err);
      resolve({ file: testFile, exitCode: 1, seconds: seconds(), reason });
    });
  });
}

async function main() {
  if (testFiles.length === 0) {
    console.log("Usage: bun run test <test-file.ts> [test-file2.ts ...]");
    console.log("Example: bun run test scripts/board-test.ts");
    console.log("\nThis script:");
    console.log(
      "  1. Rebuilds dist/ when it is missing or older than the sources (`build`, or `sync:build` after convex/ changes)",
    );
    console.log(
      "  2. Starts the Vite preview server (serves built files; port 4173, or a free one if taken)",
    );
    console.log("  3. Waits for it to be ready");
    console.log("  4. Runs your test file(s) with APP_URL set correctly");
    console.log("  5. Stops the server when done");
    reportResult(
      "no test files given",
      "no test files given; run `bun run test scripts/<name>-test.ts`",
    );
    process.exit(1);
  }

  stage = "building and starting the preview server";
  console.log("🚀 Starting preview server...");
  let browserChecked = false;
  const browserCheck = ensurePlaywrightBrowser().finally(() => {
    browserChecked = true;
  });
  const previewStart = startPreviewServer({
    onOutput: (line, stream) =>
      stream === "stderr"
        ? console.error(`[preview] ${line}`)
        : console.log(`[preview] ${line}`),
  }).then(server => {
    if (!browserChecked) stage = "checking the Playwright browser";
    noteIgnoredAppUrl(server.url);
    console.log(`✅ Server is ready at ${server.url}\n`);
    return server;
  });
  const [checked, started] = await Promise.allSettled([
    browserCheck,
    previewStart,
  ]);
  if (checked.status === "rejected") {
    if (started.status === "fulfilled") await started.value.stop();
    stage = "checking the Playwright browser";
    throw checked.reason;
  }
  if (checked.value) {
    if (started.status === "fulfilled") await started.value.stop();
    reportResult(checked.value.error, checked.value.reason);
    process.exit(1);
  }
  if (started.status === "rejected") {
    stage = "building and starting the preview server";
    throw started.reason;
  }
  const server = started.value;

  let exitCode = 0;
  const failures: TestResult[] = [];
  stage = "running the tests";
  try {
    const results = await Promise.all(
      testFiles.map(testFile =>
        runTest(testFile, server.url).then(result => {
          finished.push(result);
          return result;
        }),
      ),
    );

    const rerun = results.some(result => result.exitCode === 0)
      ? results.filter(
          result =>
            result.exitCode !== 0 &&
            result.seconds <= MAX_RERUN_SECONDS &&
            !result.visitedDeployedApp &&
            !result.reason.opensDeployedApp(),
        )
      : [];
    let rerunSeconds = 0;
    for (const result of rerun) {
      const limit = Math.min(
        MAX_RERUN_SECONDS - rerunSeconds,
        Math.max(MIN_RERUN_LIMIT_SECONDS, result.seconds * 2),
      );
      if (limit <= 0) break;
      stage = RERUN_STAGE;
      console.log(`\n🔁 Rerunning ${result.file} alone`);
      const alone = await runTest(result.file, server.url, limit);
      rerunSeconds += alone.seconds;
      if (alone.stopped) {
        console.log(
          `🔁 Stopped the rerun of ${result.file} after ${Math.round(limit)} s`,
        );
      } else {
        result.passedAlone = alone.exitCode === 0;
      }
    }

    for (const result of results) {
      if (result.exitCode !== 0) {
        failures.push(result);
        exitCode = result.exitCode;
        console.error(`\n❌ Test failed: ${result.file}`);
      } else {
        console.log(`\n✅ Test passed: ${result.file}`);
      }
    }
  } finally {
    stage = "stopping the preview server";
    console.log("\n🛑 Stopping preview server...");
    await server.stop();
  }

  if (exitCode === 0) {
    console.log("\n✅ All tests passed!");
  } else {
    console.log("\n❌ Some tests failed");
    for (const failure of failures) {
      for (const line of failure.reason.summary(
        failure.file,
        failure.exitCode,
      )) {
        console.error(line);
      }
      const note = aloneNote(failure);
      if (note) console.error(note);
    }
  }
  reportResult();

  process.exit(exitCode);
}

function crashReason(err: unknown): string {
  if (err instanceof PreviewStartError) return err.reason;
  if (!(err instanceof Error)) return `the runner crashed: ${String(err)}`;
  const frame = err.stack
    ?.split("\n")
    .map(line => line.trim())
    .find(line => line.startsWith("at "));
  return `the runner crashed while ${stage}: ${err.name}: ${err.message.split("\n")[0]}${frame ? ` (${frame})` : ""}`;
}

main().catch(err => {
  console.error("Error:", err);
  reportResult(
    err instanceof Error ? err.message : String(err),
    crashReason(err),
  );
  process.exit(1);
});
