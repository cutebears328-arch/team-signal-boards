import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseAst } from "rolldown/parseAst";
import type { ConfigEnv, UserConfig } from "vite";
import { browserProcessGuardPlugin, processReferences } from "./build-inputs";

const root = "/space";

function references(code: string) {
  return processReferences(parseAst(code, { lang: "tsx" }));
}

function transform(code: string, id: string) {
  const plugin = browserProcessGuardPlugin(root);
  const context = {
    parse: (input: string, options?: { lang?: "js" | "jsx" | "ts" | "tsx" }) =>
      parseAst(input, options),
    error: (message: string) => {
      throw new Error(message);
    },
  };
  return plugin.transform.handler.call(context, code, id);
}

describe("processReferences", () => {
  test.each([
    ['export const flag = process.env.FLAG ?? "off";', 20],
    ['export const node = typeof process !== "undefined";', 27],
    ["export const env = globalThis.process.env;", 30],
    ["const p = process;\nexport default p;", 10],
    [
      "export const f = (process: string) => process;\nexport const key = process.env.KEY;",
      66,
    ],
    [
      "declare const process: { env: Record<string, string> };\nexport const key = process.env.KEY;",
      75,
    ],
    [
      "export function f() {\n  const process = 1;\n  return process;\n}\nexport const key = process.env.KEY;",
      82,
    ],
    [
      "try {\n  run();\n} catch (process) {}\nexport const key = process.env.KEY;",
      55,
    ],
    ["export const env = (process as { env: object }).env;", 20],
    ["switch (process.env.MODE) {\n  default:\n    const process = 1;\n}", 8],
    ["for (const process of process.argv) console.log(process);", 22],
    [
      "for (let process = 0; process < 1; process++) {}\nexport const key = process.env.KEY;",
      68,
    ],
    [
      "export const f = (window: object) => window;\nexport const env = window.process.env;",
      71,
    ],
    ["for (let x = process.env.N, process = 1; x; ) {}", 13],
    ["for (let process = process.env.N; process; ) {}", 19],
    ["for (let i = 0, read = () => process.env; i < 1; i++) read();", 29],
    [
      "export const env = process.env;\nexport const mode = process.env.NODE_ENV;",
      19,
    ],
    ['export const mode = process.env["NODE_ENV"];', 20],
    ['export const key = globalThis["process"].env.KEY;', 30],
    ["export const key = window[`process`].env.KEY;", 26],
    [
      "class A {\n  static {\n    var process = 1;\n    console.log(process);\n  }\n}\nexport const key = process.env.KEY;",
      93,
    ],
    ["const p = globalThis!.process;\nexport const key = p.env.KEY;", 22],
    ["export const key = (globalThis as any).process.env.KEY;", 39],
    [
      "export const key = (window as unknown as { process: { env: Record<string, string> } }).process.env.KEY;",
      87,
    ],
    [
      'export const key = (globalThis satisfies object)["process"].env.KEY;',
      49,
    ],
    [
      'function read(value = process.env.KEY) {\n  var process = { env: { KEY: "local" } };\n  return value ?? process.env.KEY;\n}',
      22,
    ],
    [
      "export const read = (value = process.env.KEY) => {\n  var process = 1;\n  return value ?? process;\n};",
      29,
    ],
    [
      "export function read(env = window.process.env) {\n  var window = {};\n  return env ?? window;\n}",
      34,
    ],
    ["const { process: p } = globalThis;\nexport const key = p.env.KEY;", 8],
    ["const { process } = window;\nexport const key = process.env.KEY;", 8],
    ["let p;\n({ process: p } = self);\nexport const key = p.env.KEY;", 10],
    [
      'const { "process": { env } } = globalThis;\nexport const key = env.KEY;',
      8,
    ],
    [
      'const { ["process"]: p } = globalThis;\nexport const key = p.env.KEY;',
      9,
    ],
    ["export const read = ({ process: p } = globalThis) => p.env;", 23],
    ['export const key = globalThis["process" as const].env.KEY;', 30],
    ['export const key = globalThis[("process")].env.KEY;', 31],
    ['export const key = globalThis["process" satisfies string].env.KEY;', 30],
    ['export const key = globalThis["process"!].env.KEY;', 30],
    [
      'const { ["process" as const]: p } = globalThis;\nexport const key = p.env.KEY;',
      9,
    ],
  ])("finds the global in %s", (code, offset) => {
    expect(references(code)).toEqual([offset]);
  });

  test.each([
    'const process = { env: { MODE: "x" } };\nexport const mode = process.env.MODE;',
    'import process from "./process";\nexport const mode = process.env.MODE;',
    "export function run(process: { env: Record<string, string> }) {\n  return process.env.A;\n}",
    '// process.env.FLAG is read in convex/\nexport const note = "process.env.FLAG";',
    "export const box = { process: 1 };\nexport const read = (o: { process: number }) => o.process;",
    "export interface Job {\n  process: string;\n}",
    "const job = { process: () => 1 };\nconst { process } = job;\nexport const result = process();",
    "const [process] = [() => 1];\nexport const result = process();",
    "export function Step({ process, ...rest }: { process: string; id: string }) {\n  return process + rest.id;\n}",
    "export const run = (process = () => 1) => process();",
    "export const run = (...process: number[]) => process.length;",
    "export const pick = ({ a: { process } }: { a: { process: number } }) => process;",
    "for (const process of [1]) console.log(process);",
    "export class Job {\n  process = 1;\n  run() {\n    return this.process;\n  }\n}",
    "export const env: typeof process.env | null = null;",
    'import type process from "./process";\nexport type Env = typeof process;',
    "export const f = function process() {\n  return process;\n};",
    "export const read = (window: { process: () => number }) => window.process();",
    "const self = { process: () => 1 };\nexport const result = self.process();",
    "switch (1) {\n  default: {\n    const process = 2;\n    console.log(process);\n  }\n}",
    "for (let process = 0; process < 1; process++) console.log(process);",
    "for (let process = { env: { X: 1 } }, x = process.env.X; x; x--) {}",
    "for (let process: () => string = () => process.name; process.name; ) {\n  console.log(process());\n  break;\n}",
    "for (let read = () => process.env, process = { env: {} }; read(); ) {\n  break;\n}",
    'export const dev = process.env.NODE_ENV !== "production";',
    "export const mode = globalThis.process.env.NODE_ENV;",
    "export const size = process.env.NODE_ENV.length;",
    'export { process } from "./worker";',
    'export { process as run } from "./worker";',
    'export * as process from "./worker";',
    'const globalThis = { process: 1 };\nexport const n = globalThis["process"];',
    "class A {\n  static {\n    var process = 1;\n    console.log(process);\n  }\n}",
    "export const read = (window: { process: () => number }) =>\n  (window as { process: () => number }).process();",
    "export const read = (self: { process: number } | null) => self!.process;",
    "export const mode = (globalThis as any).process.env.NODE_ENV;",
    "export const mode = globalThis!.process.env.NODE_ENV;",
    "export const mode = (process as any).env.NODE_ENV;",
    "export const mode = process!.env.NODE_ENV;",
    'export function read(value = 1) {\n  var process = { env: { KEY: "local" } };\n  return process.env.KEY + value;\n}',
    "export function read(process = { env: {} }) {\n  var key = process.env;\n  return key;\n}",
    "const globalThis = { process: 1 };\nconst { process: p } = globalThis;\nexport const n = p;",
    "const job = { process: 1 };\nconst { process: p } = job;\nexport const n = p;",
    "const { document } = window;\nexport const d = document;",
    "export const read = (window: { process: number }) => {\n  const { process: p } = window;\n  return p;\n};",
    'export const d = globalThis["document" as const];',
    'const { [("document")]: d } = globalThis;\nexport const doc = d;',
  ])("ignores %s", code => {
    expect(references(code)).toEqual([]);
  });
});

describe("browserProcessGuardPlugin", () => {
  test("fails the build at the file and line that reads process in the bundle", () => {
    expect(() =>
      transform(
        'import { api } from "../convex/_generated/api";\n\nexport const key = process.env.KEY;\n',
        join(root, "src/lib/config.ts"),
      ),
    ).toThrow(
      "src/lib/config.ts:3:20: `process` does not exist in the browser, so this page would crash. Read build-time values with import.meta.env.VITE_*, or keep this code in convex/.",
    );
  });

  test.each([
    ['export const key = globalThis["process" as const].env.KEY;', 31],
    ['export const key = globalThis[("process")].env.KEY;', 32],
    ['export const key = globalThis["process" satisfies string].env.KEY;', 31],
    ['export const key = globalThis["process"!].env.KEY;', 31],
    [
      'const { ["process" as const]: p } = globalThis;\nexport const key = p.env.KEY;',
      10,
    ],
  ])("fails the build at the file and line for the wrapped key in %s", (code, column) => {
    expect(() => transform(code, join(root, "src/lib/odd.ts"))).toThrow(
      `src/lib/odd.ts:1:${column}: \`process\` does not exist in the browser`,
    );
  });

  test("passes expressions the Space's own Vite define replaces", () => {
    const plugin = browserProcessGuardPlugin(root);
    plugin.configResolved({ define: { "process.env.API_URL": '"https://x"' } });
    const context = {
      parse: (
        input: string,
        options?: { lang?: "js" | "jsx" | "ts" | "tsx" },
      ) => parseAst(input, options),
      error: (message: string) => {
        throw new Error(message);
      },
    };
    const id = join(root, "src/lib/api.ts");
    expect(
      plugin.transform.handler.call(
        context,
        "export const url = process.env.API_URL;\n",
        id,
      ),
    ).toBeNull();
    expect(() =>
      plugin.transform.handler.call(
        context,
        "export const key = process.env.KEY;\n",
        id,
      ),
    ).toThrow("src/lib/api.ts:1:20:");
  });

  test("checks project files the page imports from outside src/", () => {
    expect(() =>
      transform(
        'export const region = () => process.env.REGION ?? "eu";\n',
        join(root, "convex/shared.ts"),
      ),
    ).toThrow("convex/shared.ts:1:29:");
  });

  test.each([
    join(root, "node_modules/some-lib/index.js"),
    "/elsewhere/lib.ts",
    join(root, "src/index.css"),
  ])("leaves %s alone", id => {
    expect(transform("export const a = process.env.A;\n", id)).toBeNull();
  });

  test("the native filter only hands over project sources that name process", () => {
    const { filter } = browserProcessGuardPlugin(root).transform;
    expect(filter.code).toBe("process");
    expect(filter.id.include.test(join(root, "src/App.tsx"))).toBe(true);
    expect(filter.id.include.test(join(root, "src/App.tsx?v=1"))).toBe(true);
    expect(filter.id.include.test(join(root, "src/index.css"))).toBe(false);
    expect(
      filter.id.exclude.test(join(root, "node_modules/react/index.js")),
    ).toBe(true);
  });

  test("passes code that never names process", () => {
    expect(
      transform(
        'export const url = import.meta.env.VITE_CONVEX_URL ?? "";\n',
        join(root, "src/lib/config.ts"),
      ),
    ).toBeNull();
  });
});

describe("vite.config.ts", () => {
  test("runs the guard on worker bundles too", async () => {
    const saved = { ...process.env };
    try {
      const { default: config } = await import("../vite.config");
      const resolved = await (
        config as unknown as (env: ConfigEnv) => Promise<UserConfig>
      )({ mode: "production", command: "build" });
      const names = (resolved.worker?.plugins?.() ?? []).map(
        plugin => (plugin as { name?: string }).name,
      );
      expect(names).toContain("viktor-browser-process-guard");
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in saved)) delete process.env[key];
      }
      Object.assign(process.env, saved);
    }
  });
});
