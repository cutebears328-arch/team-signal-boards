import { afterAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  capTree,
  isSelectorFailure,
  nearCandidates,
  parseLeaf,
} from "./selector-help";
import { FailureReason, resultLine } from "./test-result";

const FAKE_PLAYWRIGHT = `
const TREE = ['- banner:', '  - link "Home":', '    - /url: /', '  - button "Sign out"', '- main:', '  - heading "Dashboard" [level=1]', '  - text: Week', '  - combobox "Week"'].join("\\n");
class Locator {
  constructor(page, selector) { this._page = page; this.selector = selector; this._selector = selector; }
  async count() { return (globalThis.PRESENT ?? []).includes(this.selector) ? 2 : this.selector.includes("missing") || (globalThis.ABSENT ?? []).includes(this.selector) ? 0 : 1; }
  page() { return this._page; }
  toString() { return this.selector; }
  async ariaSnapshot() { return TREE; }
  async click() {
    if ((await this.count()) === 0) throw new Error("click: Timeout 3000ms exceeded.\\nCall log:\\n  - waiting for " + this.selector);
  }
  async waitFor() { return this.click(); }
  async _expect(expression, options, ...rest) {
    const isNot = !!options?.isNot;
    return { matches: this.selector.includes("missing") ? isNot : !isNot, rest };
  }
}
class Page {
  locator(selector) { return new Locator(this, selector); }
  getByRole(role, { name, exact }) { return new Locator(this, "getByRole('" + role + "', { name: '" + name + "'" + (exact ? ", exact: true" : "") + " })"); }
  getByText(text, { exact }) { return new Locator(this, "getByText('" + text + "'" + (exact ? ", { exact: true }" : "") + ")"); }
  getByTestId(id) { return new Locator(this, "getByTestId('" + id + "')"); }
  async evaluate() { return globalThis.TEST_IDS ?? []; }
  url() { return "http://127.0.0.1:4173/dashboard"; }
  isClosed() { return false; }
  on(event, fn) { (this._on ??= {})[event] = fn; }
  mainFrame() { return (this._frame ??= { url: () => this._url, parentFrame: () => null }); }
  context() { return (this._context ??= { _on: {}, on(event, fn) { (this._on[event] ??= []).push(fn); } }); }
  request(request) { for (const fn of this.context()._on.request ?? []) fn(request); }
  navigate(url) { this._url = url; this._on?.framenavigated?.(this.mainFrame()); }
  redirect(...urls) {
    for (const url of urls) this.request({ isNavigationRequest: () => true, method: () => "GET", frame: () => this.mainFrame(), url: () => url });
    this.navigate(urls.at(-1));
  }
}
export const chromium = {
  launch: async () => ({ newContext: async () => ({}), newPage: async () => new Page() }),
  launchPersistentContext: async () => ({}),
};
`;

const OPEN_PAGE = `import { chromium } from "playwright";
const page = await (await chromium.launch()).newPage();
`;

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function withoutAppUrl(): Record<string, string | undefined> {
  const { APP_URL: _, ...env } = process.env;
  return env;
}

async function runScript(
  body: string,
  appUrl: string | null = "http://127.0.0.1:4173",
) {
  const root = mkdtempSync(join(tmpdir(), "selector-help-"));
  roots.push(root);
  const write = (relative: string, content: string) => {
    const path = join(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  write(
    "node_modules/playwright/package.json",
    JSON.stringify({ name: "playwright", type: "module", main: "index.js" }),
  );
  write("node_modules/playwright/index.js", FAKE_PLAYWRIGHT);
  write("package.json", JSON.stringify({ type: "module" }));
  mkdirSync(join(root, "scripts"));
  for (const file of ["selector-help.ts", "auth.ts", "space-access-mode.ts"]) {
    copyFileSync(join(import.meta.dir, file), join(root, "scripts", file));
  }
  write("scripts/case-test.ts", OPEN_PAGE + body);
  const proc = Bun.spawn(
    [
      "bun",
      "run",
      "--preload",
      "./scripts/selector-help.ts",
      "scripts/case-test.ts",
    ],
    {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      env: appUrl ? { ...process.env, APP_URL: appUrl } : withoutAppUrl(),
    },
  );
  const [stderr, exitCode] = await Promise.all([
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stderr, exitCode };
}

function reports(stderr: string): number {
  return stderr.split("🔎 Selector failed").length - 1;
}

describe("a failing test ends with the tree of its last selector failure", () => {
  test.concurrent("a locator action that times out", async () => {
    const run = await runScript(
      `await page.locator("getByRole('button', { name: 'missing' })").click();`,
    );
    expect(run.exitCode).toBe(1);
    const report = run.stderr.slice(run.stderr.indexOf("🔎"));
    expect(report).toStartWith(
      "🔎 Selector failed: getByRole('button', { name: 'missing' })\n   click: Timeout 3000ms exceeded.",
    );
    expect(report).toContain('   - heading "Dashboard" [level=1]');
    expect(report).toContain('     - link "Home"\n');
    expect(report).not.toContain("/url:");
    expect(reports(run.stderr)).toBe(1);
  });

  test.concurrent("a failed expect(locator)", async () => {
    const run = await runScript(
      `const r = await page.locator("getByText('missing')")._expect("to.be.visible", {});
if (!r.matches) process.exit(1);`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("🔎 Selector failed: getByText('missing')");
    expect(run.stderr).toContain("expect(locator) to be visible failed");
  });

  test.concurrent("only the last failure is printed", async () => {
    const run = await runScript(
      `await page.locator("#missing-probe").waitFor().catch(() => {});
await page.locator("#missing-save").click();`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("🔎 Selector failed: #missing-save");
    expect(run.stderr).not.toContain("#missing-probe");
  });
});

describe("a test whose runTest call is not awaited", () => {
  test.concurrent("prints the tree once after the action fails", async () => {
    const run = await runScript(
      `(async () => {
  await page.locator("getByRole('button', { name: 'missing' })").click();
})();`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("error: click: Timeout 3000ms exceeded.");
    expect(reports(run.stderr)).toBe(1);
    expect(run.stderr).toContain('   - heading "Dashboard" [level=1]');
  });

  test.concurrent("prints the tree once after a failed expect", async () => {
    const run = await runScript(
      `(async () => {
  const r = await page.locator("getByText('missing')")._expect("to.be.visible", {});
  if (!r.matches) throw new Error("expect failed");
})();`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("error: expect failed");
    expect(reports(run.stderr)).toBe(1);
    expect(run.stderr).toContain("expect(locator) to be visible failed");
  });

  test.concurrent("leaves a test's own rejection handler in charge", async () => {
    const run = await runScript(
      `process.on("unhandledRejection", () => console.error("OWN HANDLER"));
(async () => {
  await page.locator("#missing").click();
})();`,
    );
    expect(run.exitCode).toBe(0);
    expect(run.stderr.split("OWN HANDLER").length - 1).toBe(1);
    expect(reports(run.stderr)).toBe(0);
  });
  test.concurrent("leaves a test's one-shot rejection handler in charge", async () => {
    const run = await runScript(
      `process.once("unhandledRejection", () => console.error("OWN HANDLER"));
(async () => {
  await page.locator("#missing").click();
})();`,
    );
    expect(run.exitCode).toBe(0);
    expect(run.stderr.split("OWN HANDLER").length - 1).toBe(1);
    expect(reports(run.stderr)).toBe(0);
  });
});

describe("a failing test that opened a deployed app says so", () => {
  const DEPLOYED = "https://notes-acme.viktor.space";

  test.concurrent("names the deployed page and the path to test", async () => {
    const run = await runScript(
      `page.navigate("http://127.0.0.1:4173/");
page.navigate("${DEPLOYED}/dashboard");
page.navigate("${DEPLOYED}/login");
await page.locator("getByRole('button', { name: 'missing' })").click();`,
    );
    expect(run.exitCode).toBe(1);
    const note = run.stderr.slice(run.stderr.indexOf("🌐"));
    expect(note).toContain(`${DEPLOYED}/login`);
    expect(note).toContain("not signed in");
    expect(note).toContain('helper.goto("/dashboard")');
    expect(run.stderr.indexOf("🔎")).toBeLessThan(run.stderr.indexOf("🌐"));
  });

  test.concurrent("names a deployed app that redirected to its sign-in", async () => {
    const run = await runScript(
      `page.navigate("http://127.0.0.1:4173/");
page.redirect("${DEPLOYED}/dashboard", "https://app.viktor.com/signin");
await page.locator("getByRole('button', { name: 'missing' })").click();`,
    );
    expect(run.exitCode).toBe(1);
    const note = run.stderr.slice(run.stderr.indexOf("🌐"));
    expect(note).toContain(`${DEPLOYED}/dashboard`);
    expect(note).toContain("https://app.viktor.com/signin");
    expect(note).toContain("not signed in");
    expect(note).toContain('helper.goto("/dashboard")');
  });

  test.concurrent("records a popup's live write sent before its page event", async () => {
    const run = await runScript(
      `const { readFileSync } = await import("node:fs");
process.env.VIKTOR_TEST_DEPLOYED_LOG = process.cwd() + "/deployed.log";
page.navigate("http://127.0.0.1:4173/");
const popup = { parentFrame: () => ({}) };
page.request({ isNavigationRequest: () => false, method: () => "GET", frame: () => popup, url: () => "https://fonts.example.com/a.woff2" });
page.request({ isNavigationRequest: () => false, method: () => "POST", frame: () => popup, url: () => "https://shop.example.com/api/orders" });
page.request({ isNavigationRequest: () => true, method: () => "POST", frame: () => { throw new Error("frame not created yet"); }, url: () => "https://pay.example.com/checkout" });
console.error("LOG[" + readFileSync(process.env.VIKTOR_TEST_DEPLOYED_LOG, "utf8").trim() + "]");`,
    );
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toContain(
      "LOG[https://shop.example.com\nhttps://pay.example.com]",
    );
  });

  test.concurrent("nothing when the test passes", async () => {
    const run = await runScript(`page.navigate("${DEPLOYED}/dashboard");`);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).not.toContain("🌐");
  });

  test.concurrent("nothing once the test is back on this build", async () => {
    const run = await runScript(
      `page.navigate("${DEPLOYED}/dashboard");
page.navigate("http://127.0.0.1:4173/dashboard");
throw new Error("boom");`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).not.toContain("🌐");
  });

  test.concurrent("still names it after the test pointed APP_URL at the deployed app", async () => {
    const run = await runScript(
      `process.env.APP_URL = "${DEPLOYED}";
page.navigate("${DEPLOYED}/dashboard");
throw new Error("boom");`,
    );
    expect(run.exitCode).toBe(1);
    const note = run.stderr.slice(run.stderr.indexOf("🌐"));
    expect(note).toContain("(http://127.0.0.1:4173)");
    expect(note).toContain(`for ${DEPLOYED}/dashboard,`);
  });

  test.concurrent("names it when a test whose runTest call is not awaited crashes", async () => {
    const run = await runScript(
      `(async () => {
  page.navigate("http://127.0.0.1:4173/");
  page.navigate("${DEPLOYED}/dashboard");
  throw new Error("boom");
})();`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("boom");
    const note = run.stderr.slice(run.stderr.indexOf("🌐"));
    expect(note).toContain(`for ${DEPLOYED}/dashboard,`);
  });

  test.concurrent("nothing for an outside site that is not a deployed Space", async () => {
    const run = await runScript(
      `page.navigate("http://127.0.0.1:4173/");
page.navigate("https://example.com/checkout");
throw new Error("boom");`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("boom");
    expect(run.stderr).not.toContain("🌐");
  });

  test.concurrent("nothing and no crash without APP_URL", async () => {
    const run = await runScript(
      `page.navigate("${DEPLOYED}/dashboard");
page.redirect("${DEPLOYED}/dashboard", "${DEPLOYED}/login");
throw new Error("boom");`,
      null,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("boom");
    expect(run.stderr).not.toContain("🌐");
  });

  test.concurrent("a public deployed page names the deploy without a sign-in", async () => {
    const run = await runScript(
      `page.navigate("http://127.0.0.1:4173/");
page.navigate("${DEPLOYED}/pricing");
throw new Error("boom");`,
    );
    expect(run.exitCode).toBe(1);
    const note = run.stderr.slice(run.stderr.indexOf("🌐"));
    expect(note).toContain(`${DEPLOYED}/pricing`);
    expect(note).not.toContain("sign-in");
    expect(note).not.toContain("signed in");
    expect(note).toContain('helper.goto("/pricing")');
  });

  test.concurrent("the RESULT reason keeps the test's own error after a long deployed URL", async () => {
    const host = `${"n".repeat(26)}-notes.viktor.space`;
    const path = "/projects/12345";
    expect(`${host}${path}`).toHaveLength(60);
    const run = await runScript(
      `page.navigate("http://127.0.0.1:4173/");
page.navigate("https://${host}${path}");
page.navigate("https://${host}/login");
process.exit(1);`,
    );
    const note = run.stderr.split("\n").find(line => line.startsWith("🌐"));
    expect(note).toBeDefined();
    const error = [
      "Error: expect(locator).toBeVisible() failed",
      "Locator: getByRole('heading', { name: 'Quarterly revenue by region and product line' })",
      "Expected: visible",
      "Timeout: 10000ms",
      "Error: element(s) not found",
    ];
    const reason = new FailureReason();
    reason.feed(`${[...error, "Call log:", note].join("\n")}\n`);
    const line = resultLine({
      passed: 0,
      failedFiles: ["scripts/case-test.ts"],
      seconds: 1,
      reason: reason.text(1),
    });
    const fields = JSON.parse(line.slice("RESULT: FAIL ".length));
    expect(fields.reason).toStartWith(
      `Test opened deployed app https://${host}`,
    );
    expect(fields.reason).toContain("not signed in there");
    expect(fields.reason).toContain(`helper.goto("${path}")`);
    expect(fields.reason).toContain(error.join(" · ").slice(0, 120));
    const [failed] = reason.summary("scripts/case-test.ts", 1);
    expect(failed).toContain(note?.replace(/^🌐 /, "") ?? "");
    expect(failed).toContain("Error: element(s) not found");
  });
});

describe("a deployed app that refuses the test browser at its access gate says so", () => {
  const DEPLOYED = "https://notes-acme.viktor.space";
  const mintAnswering = (answer: object, url: string, after = "") => `
import { edgeAccessHeaders } from "./auth";
const backend = Bun.serve({ port: 0, fetch: () => Response.json(${JSON.stringify(answer)}) });
Object.assign(process.env, {
  VIKTOR_SPACES_API_URL: "http://127.0.0.1:" + backend.port,
  VIKTOR_SPACES_PROJECT_NAME: "notes",
  VIKTOR_SPACES_PROJECT_SECRET: "project-secret",
  TOOL_TOKEN: "tool-token",
});
(async () => {
  try {
    await edgeAccessHeaders("${url}");
    ${after}
  } finally {
    backend.stop(true);
  }
})();
`;
  const REFUSED = {
    success: false,
    hostname: "notes-acme.viktor.space",
    error: "Edge access denied: default_effect",
  };

  test.concurrent("names the refusing app and the path to test", async () => {
    const run = await runScript(mintAnswering(REFUSED, `${DEPLOYED}/rates`));
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("Edge access denied: default_effect");
    const note = run.stderr.split("\n").find(line => line.startsWith("🌐"));
    expect(note).toContain(`for ${DEPLOYED}/rates,`);
    expect(note).toContain("refused this test browser at its access gate");
    expect(note).not.toContain("signed in");
    expect(note).toContain('helper.goto("/rates")');
    const reason = new FailureReason();
    reason.feed(
      `Error: Edge access denied: default_effect\nThe browser launch or test sign-in failed before the test body ran.\n${note}\n`,
    );
    expect(reason.text(1)).toBe(
      `Test opened deployed app ${DEPLOYED} (it refused this test browser), not this build; use helper.goto("/rates") · Error: Edge access denied: default_effect · The browser launch or test sign-in failed before the test body ran.`,
    );
  });

  test.concurrent("still names it after the test pointed APP_URL at the deployed app", async () => {
    const run = await runScript(
      `process.env.APP_URL = "${DEPLOYED}";\n${mintAnswering(REFUSED, DEPLOYED)}`,
    );
    expect(run.exitCode).toBe(1);
    const note = run.stderr.slice(run.stderr.indexOf("🌐"));
    expect(note).toContain("(http://127.0.0.1:4173)");
    expect(note).toContain(`for ${DEPLOYED}/,`);
    expect(note).toContain('helper.goto("/")');
  });

  test.concurrent("names a refusing custom domain of the Space", async () => {
    const run = await runScript(
      mintAnswering(REFUSED, "https://notes.acme.com/team"),
    );
    expect(run.exitCode).toBe(1);
    const note = run.stderr.slice(run.stderr.indexOf("🌐"));
    expect(note).toContain("for https://notes.acme.com/team,");
    expect(note).toContain("refused this test browser");
  });

  test.concurrent("a later deployed page replaces the refusal", async () => {
    const run = await runScript(
      mintAnswering(REFUSED, `${DEPLOYED}/rates`).replace(
        `await edgeAccessHeaders("${DEPLOYED}/rates");`,
        `await edgeAccessHeaders("${DEPLOYED}/rates").catch(() => {});
    page.navigate("${DEPLOYED}/login");
    throw new Error("boom");`,
      ),
    );
    expect(run.exitCode).toBe(1);
    const note = run.stderr.slice(run.stderr.indexOf("🌐"));
    expect(note).toContain(`the page ended on ${DEPLOYED}/login`);
    expect(note).toContain("not signed in");
    expect(note).not.toContain("refused");
  });

  test.concurrent("names the app that refused, not an earlier one", async () => {
    const run = await runScript(
      mintAnswering(REFUSED, `${DEPLOYED}/rates`).replace(
        `await edgeAccessHeaders("${DEPLOYED}/rates");`,
        `page.navigate("https://other-acme.viktor.space/home");
    await edgeAccessHeaders("${DEPLOYED}/rates");`,
      ),
    );
    expect(run.exitCode).toBe(1);
    const note = run.stderr.slice(run.stderr.indexOf("🌐"));
    expect(note).toContain(`for ${DEPLOYED}/rates,`);
    expect(note).not.toContain("other-acme");
    expect(note).toContain('helper.goto("/rates")');
  });

  test.concurrent("nothing when the app grants access", async () => {
    const run = await runScript(
      mintAnswering(
        { success: true, header_name: "x-edge", token: "edge-token" },
        `${DEPLOYED}/rates`,
        'throw new Error("boom");',
      ),
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("boom");
    expect(run.stderr).not.toContain("🌐");
  });

  test.concurrent("nothing and the same error without APP_URL", async () => {
    const run = await runScript(
      mintAnswering(REFUSED, `${DEPLOYED}/rates`),
      null,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("Edge access denied: default_effect");
    expect(run.stderr).not.toContain("🌐");
  });

  test.concurrent("other requests pass through untouched", async () => {
    const run = await runScript(`
const backend = Bun.serve({ port: 0, fetch: req => new Response(req.method + " " + new URL(req.url).pathname, { status: 418 }) });
const response = await fetch("http://127.0.0.1:" + backend.port + "/api/viktor-spaces/edge-access-token", { method: "PUT", body: "plain" });
backend.stop(true);
console.error("GOT", response.status, await response.text(), typeof fetch.preconnect);
throw new Error("boom");`);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(
      "GOT 418 PUT /api/viktor-spaces/edge-access-token function",
    );
    expect(run.stderr).not.toContain("🌐");
  });
});

describe("a locator that finds nothing names what the page has instead", () => {
  test.concurrent("a label that wraps its select names the combobox", async () => {
    const run = await runScript(
      `globalThis.ABSENT = ["getByLabel('Week', { exact: true })"];
await page.locator("getByLabel('Week', { exact: true })").click();`,
    );
    expect(run.exitCode).toBe(1);
    const hint = run.stderr.split("\n").find(line => line.startsWith("💡"));
    expect(hint).toContain(
      "page.getByRole('combobox', { name: 'Week', exact: true })",
    );
    const reason = new FailureReason();
    reason.feed(
      `❌ x FAILED\nError: click: Timeout 3000ms exceeded.\nCall log:\n${run.stderr}`,
    );
    const fields = JSON.parse(
      resultLine({
        passed: 0,
        failedFiles: ["scripts/case-test.ts"],
        seconds: 1,
        reason: reason.text(1),
      }).slice("RESULT: FAIL ".length),
    );
    expect(fields.reason).toContain(
      "page.getByRole('combobox', { name: 'Week', exact: true })",
    );
    expect(fields.reason).toContain("Error: click: Timeout 3000ms exceeded.");
    const summary = reason.summary("scripts/case-test.ts", 1);
    expect(summary.at(-1)).toStartWith("   💡 ");
    expect(summary.at(-1)).toContain("getByRole('combobox'");
  });

  test.concurrent("a step that is on the page but not inside its scope", async () => {
    const selector =
      "getByTestId('card').first() >> getByRole('button', { name: 'Go' })";
    const run = await runScript(
      `globalThis.ABSENT = [${JSON.stringify(selector)}];
await page.locator(${JSON.stringify(selector)}).click();`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(
      "💡 page.getByRole('button', { name: 'Go' }) finds 1 on this page, but none inside getByTestId('card').first()",
    );
  });

  test.concurrent("a missing test id lists the page's test ids", async () => {
    const run = await runScript(
      `globalThis.ABSENT = ["getByTestId('report-ready')"];
globalThis.TEST_IDS = ["changes-panel", "discard"];
await page.locator("getByTestId('report-ready')").click();`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(
      "💡 No test id 'report-ready' on this page; it has 'changes-panel', 'discard'",
    );
  });

  test.concurrent("nothing when nothing on the page is close", async () => {
    const run = await runScript(
      `globalThis.ABSENT = ["getByText('Quarterly revenue')"];
await page.locator("getByText('Quarterly revenue')").click();`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("🔎 Selector failed");
    expect(run.stderr).not.toContain("💡");
  });

  test.concurrent("nothing when the locator does find the element", async () => {
    const run = await runScript(
      `globalThis.PRESENT = ["getByText('missing week')"];
const r = await page.locator("getByText('missing week')")._expect("to.be.visible", {});
if (!r.matches) process.exit(1);`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("🔎 Selector failed");
    expect(run.stderr).not.toContain("💡");
  });

  test.concurrent("nothing when a close name is not on the page live", async () => {
    const run = await runScript(
      `globalThis.ABSENT = ["getByLabel('Week', { exact: true })", "getByRole('combobox', { name: 'Week', exact: true })"];
await page.locator("getByLabel('Week', { exact: true })").click();`,
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).not.toContain("💡");
  });

  test.concurrent("nothing when the test passes after a failed probe", async () => {
    const run = await runScript(
      `globalThis.ABSENT = ["getByLabel('Week', { exact: true })"];
await page.locator("getByLabel('Week', { exact: true })").waitFor().catch(() => {});`,
    );
    expect(run.exitCode).toBe(0);
    expect(run.stderr).not.toContain("💡");
    expect(run.stderr).not.toContain("🔎");
  });
});

test("a locator's last step is read from its printed form", () => {
  expect(
    parseLeaf("getByRole('button', { name: 'Save', exact: true })"),
  ).toEqual({ by: "Role", role: "button", value: "Save", exact: true });
  expect(parseLeaf("getByLabel('Week', { exact: true })")).toEqual({
    by: "Label",
    role: undefined,
    value: "Week",
    exact: true,
  });
  expect(
    parseLeaf("getByRole('heading', { name: 'It\\'s \"here\"' })")?.value,
  ).toBe(`It's "here"`);
  expect(parseLeaf("getByTestId('report-ready')")?.value).toBe("report-ready");
  expect(parseLeaf("getByText(/Open d/)")).toBeUndefined();
  expect(parseLeaf("getByRole('button')")).toBeUndefined();
  expect(parseLeaf("getByRole('button', { name: /save/i })")).toBeUndefined();
  expect(parseLeaf("locator('#save')")).toBeUndefined();
});

test("close matches come from the full tree, best first", () => {
  const tree = [
    "- text: Week",
    '- combobox "Week":',
    '  - option "A" [selected]',
    '- region "Stats in numbers":',
    "  - list:",
    '    - listitem: "1"',
    "- paragraph: Open decisions 3",
    ...Array.from({ length: 300 }, (_, i) => `- listitem: row ${i}`),
    '- button "Export report"',
  ].join("\n");
  const leaf = (by: string, value: string, role?: string, exact = false) => ({
    by,
    value,
    role,
    exact,
  });
  expect(
    nearCandidates(leaf("Label", "Week", undefined, true), tree)[0],
  ).toEqual({ role: "combobox", name: "Week", exact: true });
  expect(
    nearCandidates(leaf("Role", "Stats in numbers", "list"), tree)[0],
  ).toEqual({ role: "region", name: "Stats in numbers", exact: true });
  expect(
    nearCandidates(leaf("Text", "Open decisions", undefined, true), tree)[0],
  ).toEqual({ text: "Open decisions", exact: false });
  expect(
    nearCandidates(leaf("Role", "Export reports", "button"), tree)[0],
  ).toEqual({ role: "button", name: "Export report", exact: true });
  expect(nearCandidates(leaf("Text", "Quarterly revenue"), tree)).toEqual([]);
  expect(nearCandidates(leaf("Role", "Export report", "button"), tree)).toEqual(
    [],
  );
  expect(
    nearCandidates(leaf("TestId", "report-ready"), "", [
      "report-ready-banner",
      "discard",
    ]),
  ).toEqual([{ testId: "report-ready-banner" }]);
  expect(
    nearCandidates(leaf("TestId", "reporte-listo"), "", ["tu-cambios"]),
  ).toEqual([]);
});

test("a failure without a deployed visit keeps its reason as before", () => {
  const plain = new FailureReason();
  plain.feed("❌ x FAILED\nError: click: Timeout 10000ms exceeded.\n");
  expect(plain.text(1)).toBe("Error: click: Timeout 10000ms exceeded.");
  expect(plain.summary("scripts/x-test.ts", 1)).toEqual([
    "❌ FAILED scripts/x-test.ts: Error: click: Timeout 10000ms exceeded.",
  ]);
});

describe("nothing is printed", () => {
  test.concurrent("for a passing test whose own probe timed out", async () => {
    const run = await runScript(
      `await page.locator("#missing-banner").waitFor().catch(() => {});
await page.locator("getByRole('button', { name: 'Save' })").click();`,
    );
    expect(run.exitCode).toBe(0);
    expect(run.stderr).not.toContain("🔎");
  });

  test.concurrent("for a failure that is not a selector failure", async () => {
    const run = await runScript(`throw new Error("boom");`);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).not.toContain("🔎");
  });
});

test("expect(locator) passes every argument through", async () => {
  const run = await runScript(
    `const r = await page.locator("#ok")._expect("to.be.visible", { isNot: false }, "third", 4);
console.error("REST " + JSON.stringify(r.rest));`,
  );
  expect(run.exitCode).toBe(0);
  expect(run.stderr).toContain('REST ["third",4]');
  expect(run.stderr).not.toContain("🔎");
});

test("the tree is capped", () => {
  const long = Array.from({ length: 500 }, (_, i) => `- listitem "row ${i}"`);
  const capped = capTree(long.join("\n"));
  expect(capped.split("\n").length).toBe(61);
  expect(capped).toEndWith("... (440 more lines cut)");
  expect(capTree('- main:\n  - heading "A"')).toBe('- main:\n  - heading "A"');
});

test("selector failure messages", () => {
  expect(isSelectorFailure("locator.click: Timeout 30000ms exceeded.")).toBe(
    true,
  );
  expect(
    isSelectorFailure(
      "strict mode violation: getByRole('link') resolved to 2 elements",
    ),
  ).toBe(true);
  expect(isSelectorFailure("Error: element(s) not found")).toBe(true);
  expect(isSelectorFailure("net::ERR_CONNECTION_REFUSED")).toBe(false);
});
