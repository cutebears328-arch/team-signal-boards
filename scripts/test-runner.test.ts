import { afterAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FailureReason, resultLine } from "./test-result";

function filesTestTsLoadsThroughImportsAndNamedFiles(): string[] {
  const found = new Set<string>();
  const visit = (name: string) => {
    if (found.has(name)) return;
    found.add(name);
    const source = readFileSync(join(import.meta.dir, name), "utf8");
    for (const [, ref] of source.matchAll(/"(?:\.\/)?([\w.-]+?)(?:\.ts)?"/g)) {
      const file = `${ref}.ts`;
      if (ref && existsSync(join(import.meta.dir, file))) visit(file);
    }
  };
  visit("test.ts");
  return [...found].sort();
}

const RUNNER_FILES = filesTestTsLoadsThroughImportsAndNamedFiles();

const FAKE_PREVIEW = `
const args = process.argv.slice(2);
const host = args[args.indexOf("--host") + 1];
const port = Number(args[args.indexOf("--port") + 1]);
Bun.serve({ hostname: host, port, fetch: () => new Response("ok") });
console.log(\`  Local:   http://\${host}:\${port}/\`);
`;

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function project(
  scripts: Record<string, string>,
  files: Record<string, string>,
) {
  const root = mkdtempSync(join(tmpdir(), "test-runner-"));
  roots.push(root);
  const write = (relative: string, content: string) => {
    const path = join(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  mkdirSync(join(root, "scripts"));
  for (const name of RUNNER_FILES) {
    copyFileSync(join(import.meta.dir, name), join(root, "scripts", name));
  }
  write("package.json", JSON.stringify({ type: "module", scripts }));
  write(
    "node_modules/playwright/package.json",
    JSON.stringify({ name: "playwright", type: "module", main: "index.js" }),
  );
  write(
    "node_modules/playwright/index.js",
    "export const chromium = { launch: async () => ({ close: async () => {} }) };",
  );
  write("preview.ts", FAKE_PREVIEW);
  for (const [relative, content] of Object.entries(files)) {
    write(relative, content);
  }
  return root;
}

function builtProject(files: Record<string, string>) {
  return project(
    { preview: "bun preview.ts" },
    { "dist/index.html": "<html></html>", ...files },
  );
}

function runner(root: string, args: string[]) {
  return Bun.spawn(["bun", "run", "--bun", "scripts/test.ts", ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
}

async function finish(
  stdout: ReadableStream<Uint8Array>,
  stderr: ReadableStream<Uint8Array>,
  exited: Promise<number>,
) {
  const [out, text, exitCode] = await Promise.all([
    new Response(stdout).text(),
    new Response(stderr).text(),
    exited,
  ]);
  const lines = text.trim().split("\n");
  const last = lines.pop() ?? "";
  const match = last.match(/^RESULT: (PASS|FAIL) (\{.*\})$/);
  return {
    exitCode,
    status: match?.[1],
    fields: match ? JSON.parse(match[2] ?? "{}") : null,
    before: lines.slice(-4),
    out,
    err: text,
  };
}

async function readUntil(
  stdout: ReadableStream<Uint8Array>,
  marker: string,
): Promise<ReadableStream<Uint8Array>> {
  const [watch, rest] = stdout.tee();
  const reader = watch.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  while (!seen.includes(marker)) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value);
  }
  reader.releaseLock();
  void watch.cancel();
  return rest;
}

function run(root: string, args: string[]) {
  const proc = runner(root, args);
  return finish(proc.stdout, proc.stderr, proc.exited);
}

describe("resultLine", () => {
  test("an error fails the run and stays on one line", () => {
    const line = resultLine({
      passed: 0,
      failedFiles: ["scripts/a-test.ts"],
      seconds: 1.25,
      error: `build failed\n${"x".repeat(500)}`,
    });
    expect(line).not.toContain("\n");
    expect(line.startsWith("RESULT: FAIL ")).toBe(true);
    const fields = JSON.parse(line.slice("RESULT: FAIL ".length));
    expect(fields.error.length).toBeLessThanOrEqual(300);
    expect(fields).toMatchObject({
      failed: 1,
      failed_files: ["scripts/a-test.ts"],
      seconds: 1.3,
    });
  });

  test("a passing run carries no reason, even when one is given", () => {
    const line = resultLine({
      passed: 2,
      failedFiles: [],
      seconds: 3.21,
      reason: "Error: not shown",
    });
    expect(line).toBe(
      'RESULT: PASS {"passed":2,"failed":0,"failed_files":[],"seconds":3.2}',
    );
  });

  test("a failing run adds the reason after every existing field", () => {
    const line = resultLine({
      passed: 1,
      failedFiles: ["scripts/a-test.ts"],
      seconds: 2,
      reason: "Error: expect(received).toBe(expected) · Expected: 15",
    });
    expect(line.startsWith("RESULT: FAIL ")).toBe(true);
    const fields = JSON.parse(line.slice("RESULT: FAIL ".length));
    expect(Object.keys(fields)).toEqual([
      "passed",
      "failed",
      "failed_files",
      "seconds",
      "reason",
    ]);
    expect(fields.reason).toBe(
      "Error: expect(received).toBe(expected) · Expected: 15",
    );
  });

  test("the reason is one plain line of at most 300 characters", () => {
    const esc = String.fromCharCode(27);
    const line = resultLine({
      passed: 0,
      failedFiles: ["scripts/a-test.ts"],
      seconds: 1,
      reason: `${esc}[31mError:${esc}[0m bad\n\tvalue${String.fromCharCode(7)} ${"y".repeat(400)}`,
    });
    expect(line).not.toContain("\n");
    const fields = JSON.parse(line.slice("RESULT: FAIL ".length));
    expect(fields.reason.startsWith("Error: bad value ")).toBe(true);
    expect(fields.reason.length).toBe(300);
    expect(fields.reason).toEndWith("...");
    const codes = [...fields.reason].map(c => c.charCodeAt(0));
    expect(codes.some(c => c < 32 || (c >= 127 && c <= 159))).toBe(false);
  });

  test("a run given no reason prints the line it printed before", () => {
    const line = resultLine({
      passed: 0,
      failedFiles: [],
      seconds: 0.1,
      error: "no test files given",
    });
    expect(line).toBe(
      'RESULT: FAIL {"passed":0,"failed":0,"failed_files":[],"seconds":0.1,"error":"no test files given"}',
    );
  });
});

describe("the runner's fixture", () => {
  test("copies every file the runner loads", () => {
    expect(RUNNER_FILES).toEqual(
      expect.arrayContaining([
        "build-inputs.ts",
        "preview-server.ts",
        "selector-help.ts",
        "test-result.ts",
        "test.ts",
      ]),
    );
  });

  test("test files run under the selector-help preload", async () => {
    const root = builtProject({
      "scripts/preload-test.ts": `
        import { chromium } from "playwright";
        process.exit(String(chromium.launch).includes("watchBrowser") ? 0 : 1);
      `,
    });
    const result = await run(root, ["scripts/preload-test.ts"]);
    expect(result.exitCode).toBe(0);
    expect(result.fields).toMatchObject({ passed: 1, failed: 0 });
  });
});

describe("the runner ends with one RESULT line", () => {
  test("passing and failing files", async () => {
    const root = builtProject({
      "scripts/ok-test.ts": "console.log('fine');",
      "scripts/bad-test.ts": "process.exit(1);",
    });
    const result = await run(root, [
      "scripts/ok-test.ts",
      "scripts/bad-test.ts",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.status).toBe("FAIL");
    expect(result.fields).toMatchObject({
      passed: 1,
      failed: 1,
      failed_files: ["scripts/bad-test.ts"],
      reason:
        "Failed again when rerun alone · exit code 1 and no error line; read this file's output above",
    });
    expect(typeof result.fields.seconds).toBe("number");
  });

  test("all files pass", async () => {
    const root = builtProject({ "scripts/ok-test.ts": "console.log('fine');" });
    const result = await run(root, ["scripts/ok-test.ts"]);
    expect(result.exitCode).toBe(0);
    expect(result.status).toBe("PASS");
    expect(Object.keys(result.fields)).toEqual([
      "passed",
      "failed",
      "failed_files",
      "seconds",
    ]);
    expect(result.fields).toMatchObject({ passed: 1, failed: 0 });
  });

  test("no test files", async () => {
    const result = await run(project({}, {}), []);
    expect(result.exitCode).toBe(1);
    expect(result.status).toBe("FAIL");
    expect(result.fields.error).toBe("no test files given");
    expect(result.fields.reason).toBe(
      "no test files given; run `bun run test scripts/<name>-test.ts`",
    );
  });

  test("the build fails before the server starts", async () => {
    const build =
      "echo 'src/App.tsx(3,10): error TS2305: Module has no exported member Board.' && exit 3";
    const root = project({ build, "sync:build": build }, {});
    const result = await run(root, ["scripts/a-test.ts"]);
    expect(result.exitCode).toBe(1);
    expect(result.status).toBe("FAIL");
    expect(result.fields.failed_files).toEqual(["scripts/a-test.ts"]);
    expect(result.fields.error).toContain("failed (exit 3)");
    expect(result.fields.reason).toMatch(
      /^`bun run (sync:)?build` failed \(exit 3\): src\/App\.tsx\(3,10\): error TS2305: Module has no exported member Board\.$/,
    );
  });

  test("the preview server does not start", async () => {
    const root = project(
      { preview: "bun preview.ts" },
      {
        "dist/index.html": "<html></html>",
        "preview.ts":
          "console.log('vite v7'); console.error(\"Error: Cannot find module 'vite'\"); process.exit(1);",
      },
    );
    const result = await run(root, ["scripts/a-test.ts"]);
    expect(result.exitCode).toBe(1);
    expect(result.status).toBe("FAIL");
    expect(result.fields.error).toStartWith("Preview server failed to start.");
    expect(result.fields.reason).toBe(
      "the preview server did not start: Error: Cannot find module 'vite'",
    );
  });

  test("the browser install fails", async () => {
    const root = builtProject({
      "node_modules/playwright/index.js":
        'export const chromium = { launch: async () => { throw new Error("browserType.launch: Executable doesn\'t exist at /cache/headless_shell\\n╔════╗"); } };',
    });
    const result = await run(root, ["scripts/a-test.ts"]);
    expect(result.exitCode).toBe(1);
    expect(result.fields.error).toBe("the Playwright browser install failed");
    expect(result.fields.reason).toBe(
      "the Playwright browser install failed (exit 1); the browser launch said: browserType.launch: Executable doesn't exist at /cache/headless_shell",
    );
  });

  test("a crashing test file", async () => {
    const root = builtProject({
      "scripts/crash-test.ts": "throw new Error('boom');",
    });
    const result = await run(root, ["scripts/crash-test.ts"]);
    expect(result.exitCode).toBe(1);
    expect(result.fields.failed_files).toEqual(["scripts/crash-test.ts"]);
    expect(result.fields.reason).toBe("error: boom");
  });

  test("interrupted while a test runs", async () => {
    const root = builtProject({
      "scripts/slow-test.ts": "await Bun.sleep(60_000);",
    });
    const proc = runner(root, ["scripts/slow-test.ts"]);
    const rest = await readUntil(proc.stdout, "] Starting");
    proc.kill("SIGTERM");
    const result = await finish(rest, proc.stderr, proc.exited);
    expect(result.exitCode).toBe(143);
    expect(result.status).toBe("FAIL");
    expect(result.fields.failed_files).toEqual(["scripts/slow-test.ts"]);
    expect(result.fields.error).toContain("SIGTERM");
    expect(result.fields.reason).toBe(
      "interrupted by SIGTERM while running the tests; not finished: scripts/slow-test.ts",
    );
  });

  test("interrupted while the preview server starts", async () => {
    const root = project(
      { preview: "bun preview.ts" },
      {
        "dist/index.html": "<html></html>",
        "preview.ts": "await Bun.sleep(60_000);",
      },
    );
    const proc = runner(root, ["scripts/a-test.ts"]);
    const rest = await readUntil(proc.stdout, "Starting preview server");
    proc.kill("SIGTERM");
    const result = await finish(rest, proc.stderr, proc.exited);
    expect(result.status).toBe("FAIL");
    expect(result.fields.reason).toBe(
      "interrupted by SIGTERM while building and starting the preview server; not finished: scripts/a-test.ts",
    );
  });
});

const RUN_TEST_FAILURE = `
console.log("🧪 Running: totals");
console.error("❌ totals FAILED");
console.error("Error: expect(received).toBe(expected) // Object.is equality\\n\\nExpected: 15\\nReceived: 4");
console.log("📸 Screenshot saved: tmp/error.png");
for (let i = 0; i < 80; i++) console.log("[CONVEX Q(tasks:list)] Function executed in 1 ms");
process.exit(1);
`;

describe("a failed run names each failure above the RESULT line", () => {
  test("the test's own error, under any tail", async () => {
    const root = builtProject({ "scripts/totals-test.ts": RUN_TEST_FAILURE });
    const result = await run(root, ["scripts/totals-test.ts"]);
    expect(result.exitCode).toBe(1);
    expect(result.status).toBe("FAIL");
    expect(result.before.at(-1)).toBe(
      "❌ FAILED scripts/totals-test.ts: Error: expect(received).toBe(expected) // Object.is equality · Expected: 15 · Received: 4",
    );
    expect(result.before.at(-1)).toBe(
      `❌ FAILED scripts/totals-test.ts: ${result.fields.reason}`,
    );
  });

  test("a crash and a silent exit", async () => {
    const root = builtProject({
      "scripts/crash-test.ts": "throw new TypeError('config is undefined');",
      "scripts/quiet-test.ts": "process.exit(3);",
      "scripts/ok-test.ts": "console.log('fine');",
    });
    const result = await run(root, [
      "scripts/crash-test.ts",
      "scripts/quiet-test.ts",
      "scripts/ok-test.ts",
    ]);
    expect(result.exitCode).toBe(3);
    expect(result.before).toEqual([
      "❌ FAILED scripts/crash-test.ts: TypeError: config is undefined",
      "   🔁 Failed again when rerun alone",
      "❌ FAILED scripts/quiet-test.ts: exit code 3 and no error line; read this file's output above",
      "   🔁 Failed again when rerun alone",
    ]);
    const first = result.fields.failed_files[0];
    expect(result.fields.reason).toBe(
      first === "scripts/crash-test.ts"
        ? "Failed again when rerun alone · TypeError: config is undefined"
        : "Failed again when rerun alone · exit code 3 and no error line; read this file's output above",
    );
  });

  test("the closing lines come last on stderr, once", async () => {
    const root = builtProject({ "scripts/totals-test.ts": RUN_TEST_FAILURE });
    const result = await run(root, ["scripts/totals-test.ts"]);
    expect(result.status).toBe("FAIL");
    expect(result.out).not.toContain("RESULT:");
    expect(result.out).not.toContain("❌ FAILED");
    expect(result.err.match(/^RESULT: /gm)?.length).toBe(1);
    expect(result.err.match(/^❌ FAILED /gm)?.length).toBe(1);
    expect(result.out.trim().split("\n").at(-1)).toBe("❌ Some tests failed");
  });

  test("joined streams keep the closing lines last", async () => {
    const root = builtProject({ "scripts/totals-test.ts": RUN_TEST_FAILURE });
    const proc = Bun.spawn(
      ["sh", "-c", "bun run --bun scripts/test.ts scripts/totals-test.ts 2>&1"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const text = await new Response(proc.stdout).text();
    await proc.exited;
    const lines = text.trim().split("\n");
    expect(lines.at(-1)).toStartWith("RESULT: FAIL ");
    expect(lines.at(-2)).toStartWith("❌ FAILED scripts/totals-test.ts: ");
    expect(lines.indexOf("❌ Some tests failed")).toBeLessThan(
      lines.length - 2,
    );
    expect(lines.indexOf("🛑 Stopping preview server...")).toBeLessThan(
      lines.indexOf("❌ Some tests failed"),
    );
  });

  test("nothing extra on a passing run", async () => {
    const root = builtProject({
      "scripts/ok-test.ts": "console.log('Error: shown on purpose');",
    });
    const result = await run(root, ["scripts/ok-test.ts"]);
    expect(result.status).toBe("PASS");
    expect(result.before.join("\n")).not.toContain("❌ FAILED");
  });
});

const WRITER_TEST = `
import { existsSync, rmSync, writeFileSync } from "node:fs";
writeFileSync("busy", "");
const until = Date.now() + 60_000;
while (!existsSync("reader-done") && Date.now() < until) await Bun.sleep(50);
rmSync("busy", { force: true });
`;

const READER_TEST = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const runs = existsSync("reader-runs") ? Number(readFileSync("reader-runs", "utf8")) + 1 : 1;
writeFileSync("reader-runs", String(runs));
const until = Date.now() + 60_000;
while (runs === 1 && !existsSync("busy") && Date.now() < until) await Bun.sleep(50);
const shared = existsSync("busy");
writeFileSync("reader-done", "");
if (shared) {
  console.error("❌ totals FAILED");
  console.error("Error: expect(received).toBe(expected) // Object.is equality\\n\\nExpected: 1\\nReceived: 2");
  process.exit(1);
}
`;

function starts(result: { out: string }, file: string): number {
  const label = new RegExp(`🧪 \\[${file}\\s*\\] Starting`, "g");
  return result.out.match(label)?.length ?? 0;
}

describe("a file that failed beside others is rerun alone", () => {
  test("it passes alone: the run still fails and says the files share data", async () => {
    const root = builtProject({
      "scripts/writer-test.ts": WRITER_TEST,
      "scripts/reader-test.ts": READER_TEST,
    });
    const result = await run(root, [
      "scripts/reader-test.ts",
      "scripts/writer-test.ts",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.status).toBe("FAIL");
    expect(result.fields).toMatchObject({
      passed: 1,
      failed: 1,
      failed_files: ["scripts/reader-test.ts"],
      reason:
        "Passed when rerun alone · Error: expect(received).toBe(expected) // Object.is equality · Expected: 1 · Received: 2",
    });
    expect(result.out).toContain("🔁 Rerunning scripts/reader-test.ts alone");
    expect(starts(result, "reader-test")).toBe(2);
    expect(starts(result, "writer-test")).toBe(1);
    expect(result.before.at(-1)).toStartWith(
      "   🔁 Passed when rerun alone: files run together share one test user and database",
    );
  });

  test("it fails alone too: the reason says so", async () => {
    const root = builtProject({
      "scripts/ok-test.ts": "console.log('fine');",
      "scripts/totals-test.ts": RUN_TEST_FAILURE,
    });
    const result = await run(root, [
      "scripts/totals-test.ts",
      "scripts/ok-test.ts",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.fields.reason).toBe(
      "Failed again when rerun alone · Error: expect(received).toBe(expected) // Object.is equality · Expected: 15 · Received: 4",
    );
    expect(starts(result, "totals-test")).toBe(2);
    expect(result.before.slice(-2)).toEqual([
      "❌ FAILED scripts/totals-test.ts: Error: expect(received).toBe(expected) // Object.is equality · Expected: 15 · Received: 4",
      "   🔁 Failed again when rerun alone",
    ]);
  });

  test("interrupted while rerunning: the RESULT line says so", async () => {
    const root = builtProject({
      "scripts/ok-test.ts": "console.log('fine');",
      "scripts/slow-test.ts":
        "import { existsSync, writeFileSync } from 'node:fs'; if (!existsSync('ran')) { writeFileSync('ran', ''); process.exit(1); } await Bun.sleep(60_000);",
    });
    const proc = runner(root, ["scripts/slow-test.ts", "scripts/ok-test.ts"]);
    const rest = await readUntil(proc.stdout, "🔁 Rerunning");
    proc.kill("SIGTERM");
    const result = await finish(rest, proc.stderr, proc.exited);
    expect(result.exitCode).toBe(143);
    expect(result.status).toBe("FAIL");
    expect(result.fields.failed_files).toEqual(["scripts/slow-test.ts"]);
    expect(result.fields.error).toBe(
      "interrupted by SIGTERM while rerunning a failed file alone",
    );
  });

  test("a rerun that hangs is stopped and the run ends", async () => {
    const root = builtProject({
      "scripts/ok-test.ts": "console.log('fine');",
      "scripts/slow-test.ts":
        "import { existsSync, writeFileSync } from 'node:fs'; if (!existsSync('ran')) { writeFileSync('ran', ''); process.exit(1); } await Bun.sleep(120_000);",
    });
    const result = await run(root, [
      "scripts/slow-test.ts",
      "scripts/ok-test.ts",
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.out).toContain(
      "🔁 Stopped the rerun of scripts/slow-test.ts after 10 s",
    );
    expect(result.err).not.toContain("🔁");
    expect(result.fields.reason).toBe(
      "exit code 1 and no error line; read this file's output above",
    );
    expect(result.fields.seconds).toBeLessThan(60);
  }, 90_000);

  test("no rerun for a test that came back from a deployed app", async () => {
    const root = builtProject({
      "scripts/ok-test.ts": "console.log('fine');",
      "scripts/back-test.ts":
        "import { noteDeployedVisit } from './selector-help'; noteDeployedVisit('https://demo.viktor.space/form'); noteDeployedVisit(new URL('/', process.env.APP_URL).href); console.error('Error: expected 1, got 2'); process.exit(1);",
    });
    const result = await run(root, [
      "scripts/back-test.ts",
      "scripts/ok-test.ts",
    ]);
    expect(result.status).toBe("FAIL");
    expect(result.out).not.toContain("🔁");
    expect(result.err).not.toContain("🌐");
    expect(starts(result, "back-test")).toBe(1);
    expect(result.fields.reason).toBe("Error: expected 1, got 2");
  });

  test("no rerun for a test that visited a live site on another domain", async () => {
    const root = builtProject({
      "scripts/ok-test.ts": "console.log('fine');",
      "scripts/away-test.ts":
        "import { noteDeployedVisit } from './selector-help'; noteDeployedVisit('https://shop.example.com/checkout'); noteDeployedVisit(new URL('/', process.env.APP_URL).href); console.error('Error: expected 1, got 2'); process.exit(1);",
      "scripts/local-test.ts":
        "import { noteDeployedVisit } from './selector-help'; noteDeployedVisit('http://localhost:4173/'); noteDeployedVisit('about:blank'); console.error('Error: expected 1, got 2'); process.exit(1);",
    });
    const away = await run(root, [
      "scripts/away-test.ts",
      "scripts/ok-test.ts",
    ]);
    expect(away.status).toBe("FAIL");
    expect(away.out).not.toContain("🔁");
    expect(starts(away, "away-test")).toBe(1);
    const local = await run(root, [
      "scripts/local-test.ts",
      "scripts/ok-test.ts",
    ]);
    expect(local.out).toContain("🔁 Rerunning scripts/local-test.ts alone");
    expect(starts(local, "local-test")).toBe(2);
  });

  test("no rerun after a write or frame to a live site; reads and the Space's own backend still rerun", async () => {
    const requests = (list: object[]) =>
      `import { noteBrowserRequest } from './selector-help'; process.env.VITE_LIVEBASE_URL = 'https://lb.example.dev/apps/x-dev'; for (const request of ${JSON.stringify(list)}) noteBrowserRequest(request); console.error('Error: expected 1, got 2'); process.exit(1);`;
    const call = (url: string, method = "POST", navigation = false) => ({
      url,
      method,
      navigation,
      mainFrame: false,
    });
    const blocked = {
      write: [call("https://shop.example.com/api/orders")],
      frame: [call("https://demo.viktor.space/", "GET", true)],
      prod: [call("https://lb.example.dev/apps/x-prod/action")],
      sibling: [call("https://lb.example.dev/apps/x-dev2/action")],
      socket: [call("wss://live.example.com/ws", "CONNECT")],
    };
    const root = builtProject({
      "scripts/ok-test.ts": "console.log('fine');",
      "scripts/reads-test.ts": requests([
        call("https://fonts.example.com/font.woff2", "GET"),
        call("https://lb.example.dev/apps/x-dev/action"),
        call("wss://lb.example.dev/apps/x-dev/sync", "CONNECT"),
        call("http://127.0.0.1:4173/api/items"),
      ]),
      ...Object.fromEntries(
        Object.entries(blocked).map(([name, list]) => [
          `scripts/${name}-test.ts`,
          requests(list),
        ]),
      ),
    });
    for (const name of Object.keys(blocked)) {
      const result = await run(root, [
        `scripts/${name}-test.ts`,
        "scripts/ok-test.ts",
      ]);
      expect(result.status).toBe("FAIL");
      expect(result.out).not.toContain("🔁");
      expect(starts(result, `${name}-test`)).toBe(1);
    }
    const reads = await run(root, [
      "scripts/reads-test.ts",
      "scripts/ok-test.ts",
    ]);
    expect(reads.out).toContain("🔁 Rerunning scripts/reads-test.ts alone");
    expect(starts(reads, "reads-test")).toBe(2);
  });

  test("no rerun when every file failed, or for a single file", async () => {
    const root = builtProject({
      "scripts/bad-test.ts": "process.exit(1);",
      "scripts/worse-test.ts": "process.exit(2);",
    });
    const both = await run(root, [
      "scripts/bad-test.ts",
      "scripts/worse-test.ts",
    ]);
    const single = await run(root, ["scripts/bad-test.ts"]);
    for (const result of [both, single]) {
      expect(result.status).toBe("FAIL");
      expect(result.out).not.toContain("🔁");
      expect(result.err).not.toContain("🔁");
      expect(result.fields.reason).toStartWith("exit code ");
      expect(starts(result, "bad-test")).toBe(1);
    }
  });

  test("no rerun for a test that opened a deployed app", async () => {
    const root = builtProject({
      "scripts/ok-test.ts": "console.log('fine');",
      "scripts/prod-test.ts":
        "console.error('🌐 The test left this build (http://127.0.0.1:4173) for https://demo.viktor.space, the deployed app with the last deploy code and data. Test this build with helper.goto(\"/\").'); console.error('Error: page.click: Timeout 30000ms exceeded.'); process.exit(1);",
    });
    const result = await run(root, [
      "scripts/prod-test.ts",
      "scripts/ok-test.ts",
    ]);
    expect(result.status).toBe("FAIL");
    expect(result.out).not.toContain("🔁");
    expect(starts(result, "prod-test")).toBe(1);
    expect(result.fields.reason).toStartWith(
      "Test opened deployed app https://demo.viktor.space",
    );
  });
});

function reasonOf(lines: string[], file = "scripts/a-test.ts", exitCode = 1) {
  const reason = new FailureReason();
  for (const line of lines) reason.add(line);
  return reason.summary(file, exitCode);
}

describe("FailureReason", () => {
  test("the first failed test wins over later errors", () => {
    expect(
      reasonOf([
        "Error: logged by the app before the test failed",
        "❌ first FAILED",
        "Error: click: Timeout 30000ms exceeded.",
        "Call log:",
        "  - waiting for getByRole('button', { name: 'Save' })",
        "❌ second FAILED",
        "Error: something later",
        "error: click: Timeout 30000ms exceeded.",
        "🔎 Selector failed: getByRole('button', { name: 'Save' })",
        "   click: Timeout 30000ms exceeded.",
        "   Accessibility tree of http://127.0.0.1:4173/ at the failure",
      ]),
    ).toEqual([
      "❌ FAILED scripts/a-test.ts: Error: click: Timeout 30000ms exceeded.",
      "   🔎 Selector failed: getByRole('button', { name: 'Save' }) (accessibility tree above)",
    ]);
  });

  test("an assertion stops at bun's code frame", () => {
    expect(
      reasonOf([
        "❌ total FAILED",
        "Error: expect(received).toBe(expected) // Object.is equality",
        "Expected: 15",
        "Received: 1",
        "9277 |",
        "9278 |   expect(total).toBe(15);",
      ])[0],
    ).toBe(
      "❌ FAILED scripts/a-test.ts: Error: expect(received).toBe(expected) // Object.is equality · Expected: 15 · Received: 1",
    );
  });

  test("a sign-in failure keeps its note", () => {
    expect(
      reasonOf([
        "❌ dashboard FAILED",
        "Error: Signing in via a minted space session failed: 403",
        "The browser launch or test sign-in failed before the test body ran.",
        "error: Signing in via a minted space session failed: 403",
      ])[0],
    ).toBe(
      "❌ FAILED scripts/a-test.ts: Error: Signing in via a minted space session failed: 403 · The browser launch or test sign-in failed before the test body ran.",
    );
  });

  test("a selector failure alone names the selector and its error", () => {
    expect(
      reasonOf([
        "🔎 Selector failed: getByRole('link')",
        "   click: Error: strict mode violation: getByRole('link') resolved to 2 elements:",
        "   Accessibility tree of http://127.0.0.1:4173/ at the failure",
        "   - main:",
      ]),
    ).toEqual([
      "❌ FAILED scripts/a-test.ts: 🔎 Selector failed: getByRole('link') · click: Error: strict mode violation: getByRole('link') resolved to 2 elements:",
    ]);
  });

  test("a line split across stderr chunks is read whole", () => {
    const reason = new FailureReason();
    reason.feed("❌ save FAILED\nErr");
    reason.feed("or: expected Save button to be visible\nExpected: visible\n");
    reason.feed("Received: hidden");
    reason.flush();
    expect(reason.summary("scripts/a-test.ts", 1)[0]).toBe(
      "❌ FAILED scripts/a-test.ts: Error: expected Save button to be visible · Expected: visible · Received: hidden",
    );
  });

  test("long messages are cut to five lines and 400 characters", () => {
    const [line] = reasonOf([
      "Error: first",
      "two",
      "three",
      "four",
      "five",
      "six",
    ]);
    expect(line).toBe(
      "❌ FAILED scripts/a-test.ts: Error: first · two · three · four · five",
    );
    const [long] = reasonOf([`Error: ${"x".repeat(1000)}`]);
    expect(long?.length).toBe("❌ FAILED scripts/a-test.ts: ".length + 400);
    expect(long).toEndWith("...");
  });
});

function browserAfterPreview(missing: boolean): string {
  const outcome = missing
    ? `throw new Error("browserType.launch: Executable doesn't exist at /cache/headless_shell");`
    : "return { close: async () => {} };";
  return `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
export const chromium = {
  launch: async () => {
    const deadline = Date.now() + 20_000;
    const previewStarted = () =>
      existsSync("timeline.log") && readFileSync("timeline.log", "utf8").includes("preview-start");
    while (!previewStarted() && Date.now() < deadline) await Bun.sleep(50);
    appendFileSync("timeline.log", "launch-end\\n");
    ${outcome}
  },
};
`;
}

const HANGING_BROWSER =
  "export const chromium = { launch: () => new Promise(() => {}) };";

const RECORDED_PREVIEW = `
import { appendFileSync } from "node:fs";
appendFileSync("timeline.log", "preview-start\\n");
appendFileSync("preview.pid", \`\${process.pid}\\n\`);
${FAKE_PREVIEW}`;

function timeline(root: string): string[] {
  const path = join(root, "timeline.log");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("the browser check runs while the preview server starts", () => {
  test("the preview server starts before the browser check ends", async () => {
    const root = builtProject({
      "node_modules/playwright/index.js": browserAfterPreview(false),
      "preview.ts": RECORDED_PREVIEW,
      "scripts/ok-test.ts": "console.log('fine');",
    });
    const result = await run(root, ["scripts/ok-test.ts"]);
    expect(result.exitCode).toBe(0);
    expect(result.status).toBe("PASS");
    expect(timeline(root)).toEqual(["preview-start", "launch-end"]);
  }, 60_000);

  test("a failed browser install stops the preview server it started beside", async () => {
    const root = builtProject({
      "node_modules/playwright/index.js": browserAfterPreview(true),
      "preview.ts": RECORDED_PREVIEW,
    });
    const result = await run(root, ["scripts/a-test.ts"]);
    expect(result.exitCode).toBe(1);
    expect(result.fields.error).toBe("the Playwright browser install failed");
    expect(result.fields.reason).toStartWith(
      "the Playwright browser install failed (exit 1); the browser launch said: browserType.launch: Executable doesn't exist",
    );
    expect(timeline(root)).toEqual(["preview-start", "launch-end"]);
    const pids = readFileSync(join(root, "preview.pid"), "utf8")
      .trim()
      .split("\n")
      .map(Number);
    const deadline = Date.now() + 20_000;
    while (pids.some(alive) && Date.now() < deadline) await Bun.sleep(200);
    expect(pids.filter(alive)).toEqual([]);
  }, 60_000);

  test("interrupted after the server is ready, while the browser check runs", async () => {
    const root = builtProject({
      "node_modules/playwright/index.js": HANGING_BROWSER,
      "preview.ts": RECORDED_PREVIEW,
    });
    const proc = runner(root, ["scripts/a-test.ts"]);
    const rest = await readUntil(proc.stdout, "Server is ready");
    proc.kill("SIGTERM");
    const result = await finish(rest, proc.stderr, proc.exited);
    expect(result.status).toBe("FAIL");
    expect(result.fields.reason).toBe(
      "interrupted by SIGTERM while checking the Playwright browser; not finished: scripts/a-test.ts",
    );
  }, 60_000);
});
