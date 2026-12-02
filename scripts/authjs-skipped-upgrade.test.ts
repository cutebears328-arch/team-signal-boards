import { afterEach, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CONVEX_GENERATED_STUBS } from "./fixtures/convex-generated";

const BASE = resolve(import.meta.dir, "..");
const LEGACY = resolve(import.meta.dir, "../../legacy");
const AUTHJS = "src/lib/viktor-spaces-access/authjs.ts";
const NEW_AUTHJS_NAMES = new Set([
  "VIKTOR_PROVEN_WORD_SWITCH",
  "VIKTOR_EMAIL_PROVEN_CHECK_PATH",
  "VIKTOR_EMAIL_PROVEN_CHECK_TIMEOUT_MS",
  "viktorProvenWordOn",
  "markViktorProvenWordMounted",
  "ViktorEmailWord",
  "ViktorAccountLookup",
  "withViktorAccountLookup",
  "viktorEmailWord",
]);
const savedSwitch = process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD;
const dirs: string[] = [];

afterEach(() => {
  if (savedSwitch === undefined) {
    delete process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD;
  } else {
    process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = savedSwitch;
  }
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function exportedNames(source: string) {
  const values: string[] = [];
  const types: string[] = [];
  const declared =
    /export\s+(?:async\s+)?(function|const|let|class|type|interface)\s+([A-Za-z_$][\w$]*)/g;
  for (const [, kind, name] of source.matchAll(declared)) {
    (kind === "type" || kind === "interface" ? types : values).push(name);
  }
  return { values, types };
}

function spaceWithSkippedAuthjs(template: string) {
  const dir = mkdtempSync(join(tmpdir(), "authjs-skipped-"));
  dirs.push(dir);
  for (const part of ["convex", "src", "demo", "package.json"]) {
    if (part === "demo" && !existsSync(join(template, part))) continue;
    cpSync(join(template, part), join(dir, part), {
      recursive: true,
      filter: source => !source.includes("node_modules"),
    });
  }
  rmSync(join(dir, "convex/_generated"), { recursive: true, force: true });
  mkdirSync(join(dir, "convex/_generated"));
  for (const [name, body] of Object.entries(CONVEX_GENERATED_STUBS)) {
    writeFileSync(join(dir, "convex/_generated", name), body);
  }
  const current = readFileSync(join(template, AUTHJS), "utf8");
  const { values, types } = exportedNames(current);
  writeFileSync(
    join(dir, "src/lib/viktor-spaces-access/authjsBody.ts"),
    current,
  );
  const keep = (names: string[]) =>
    names.filter(name => !NEW_AUTHJS_NAMES.has(name)).join(", ");
  writeFileSync(
    join(dir, AUTHJS),
    `export { ${keep(values)} } from "./authjsBody";\nexport type { ${keep(types)} } from "./authjsBody";\n// the builder's own edit\n`,
  );
  const modules = existsSync(join(template, "node_modules"))
    ? join(template, "node_modules")
    : join(BASE, "node_modules");
  symlinkSync(modules, join(dir, "node_modules"));
  return dir;
}

function bundleErrors(dir: string) {
  const entries = readdirSync(join(dir, "convex"))
    .filter(name => /\.tsx?$/.test(name) && !name.endsWith(".d.ts"))
    .map(name => join("convex", name));
  const run = Bun.spawnSync(
    [
      join(dir, "node_modules/.bin/esbuild"),
      ...entries,
      "--bundle",
      "--splitting",
      "--format=esm",
      "--platform=neutral",
      "--packages=external",
      "--log-level=error",
      `--outdir=${join(dir, "out")}`,
    ],
    { cwd: dir },
  );
  return { code: run.exitCode, output: run.stderr.toString() };
}

function typecheckErrors(dir: string) {
  writeFileSync(
    join(dir, "convex/typecheckProbe.ts"),
    'export const probe: number = "the typecheck ran";\n',
  );
  const run = Bun.spawnSync(
    [join(dir, "node_modules/.bin/tsc"), "-p", "convex", "--noEmit"],
    { cwd: dir },
  );
  return `${run.stdout.toString()}${run.stderr.toString()}`
    .split("\n")
    .filter(line => line.includes("error TS"));
}

const rows: Array<[string, string]> = [["base", BASE]];
if (existsSync(LEGACY)) rows.push(["legacy", LEGACY]);

for (const [name, template] of rows) {
  test(`${name}, authjs.ts skipped by the upgrade: the Space still bundles and typechecks`, () => {
    const dir = spaceWithSkippedAuthjs(template);
    const bundle = bundleErrors(dir);
    expect(bundle.output).toBe("");
    expect(bundle.code).toBe(0);
    const errors = typecheckErrors(dir);
    expect(errors.length).toBe(1);
    expect(errors[0]).toContain("typecheckProbe.ts");
  }, 240_000);
}

for (const [name, template] of rows) {
  test(`${name}, authjs.ts skipped by the upgrade: the Viktor callback stays Convex Auth's own, switch on`, async () => {
    process.env.VIKTOR_SPACES_HANDOFF_PROVEN_WORD = "on";
    const dir = spaceWithSkippedAuthjs(template);
    const { httpActionGeneric, httpRouter } = await import(
      join(dir, "node_modules/convex/server")
    );
    const callback = await import(
      join(dir, "convex/viktorProvenWordCallback.ts")
    );
    const http = httpRouter();
    const stock = httpActionGeneric(async () => new Response("stock"));
    for (const method of ["GET", "POST"] as const) {
      http.route({ pathPrefix: "/api/auth/", method, handler: stock });
    }
    callback.addViktorProvenWordCallback(http);
    for (const method of ["GET", "POST"] as const) {
      const match = http.lookup("/api/auth/callback/viktor", method);
      expect(match?.[0]).toBe(stock);
      expect(match?.[2]).toBe("/api/auth/*");
    }
    let lookups = 0;
    const ctx = {
      runQuery: async () => {
        lookups += 1;
        return true;
      },
    };
    expect(
      await callback.withViktorAccountLookupIn(ctx, async () => "main"),
    ).toBe("main");
    expect(lookups).toBe(0);
  });
}
