import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const base = join(import.meta.dir, "..");
const tsc = join(base, "node_modules", ".bin", "tsc");
const nodeTypes = { types: ["vite/client", "node"] };
const envShape = "{ env: Record<string, string | undefined> }";

type Case = {
  files: Record<string, string>;
  options?: Record<string, unknown>;
};

const cases: Record<string, Case> = {
  "process.env in a backend file": {
    files: {
      "backend.ts":
        'export const region = (): string => process.env.REGION ?? "eu";\n',
    },
  },
  "Node members with node in types": {
    files: {
      "backend.ts":
        "export const where = (): string => process.platform + process.cwd() + String(process.env.HOME);\n",
    },
    options: nodeTypes,
  },
  "Node members after a node types reference": {
    files: {
      "backend.ts":
        '/// <reference types="node" />\nexport const where = (): string => process.platform + process.cwd() + Buffer.from("a").length;\n',
    },
  },
  "an own declare const process in a .d.ts": {
    files: {
      "env.d.ts": `declare const process: ${envShape};\n`,
      "backend.ts":
        'export const region = (): string => process.env.REGION ?? "eu";\n',
    },
  },
  "an own declare var process: any in a .d.ts": {
    files: {
      "env.d.ts": "declare var process: any;\n",
      "backend.ts":
        'export const region = (): string => process.env.REGION ?? "eu";\n',
    },
  },
  "an own declare global var process of the same shape": {
    files: {
      "env.ts": `export {};\n\ndeclare global {\n  var process: ${envShape};\n}\n`,
      "backend.ts":
        'export const region = (): string => process.env.REGION ?? "eu";\n',
    },
  },
  "a module-level declare const process in a backend file": {
    files: {
      "backend.ts": `declare const process: ${envShape};\nexport const region = (): string => process.env.REGION ?? "eu";\n`,
    },
  },
  "a wrong type on process.env": {
    files: {
      "backend.ts": "export const region: number = process.env.REGION;\n",
    },
  },
  "a wrong type on process.env with node in types": {
    files: {
      "backend.ts": "export const region: number = process.env.REGION;\n",
    },
    options: nodeTypes,
  },
};

let scratch = "";
const results: Record<string, { code: number; output: string }> = {};

async function typecheck(name: string, { files, options = {} }: Case) {
  const project = join(scratch, name.replace(/[^a-z0-9]+/gi, "-"));
  mkdirSync(project, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    writeFileSync(join(project, file), text);
  }
  writeFileSync(
    join(project, "tsconfig.json"),
    JSON.stringify({
      extends: join(base, "tsconfig.app.json"),
      compilerOptions: {
        tsBuildInfoFile: null,
        types: ["vite/client"],
        skipLibCheck: true,
        ...options,
      },
      include: [],
      files: [
        join(base, "src", "vite-env.d.ts"),
        ...Object.keys(files).map(file => join(project, file)),
      ],
    }),
  );
  const proc = Bun.spawn([tsc, "-p", join(project, "tsconfig.json")], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  results[name] = { code, output: stdout + stderr };
}

beforeAll(async () => {
  const cache = join(base, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(join(cache, "process-types-"));
  await Promise.all(
    Object.entries(cases).map(([name, c]) => typecheck(name, c)),
  );
});

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe("process types in the app program", () => {
  test.each([
    "process.env in a backend file",
    "Node members with node in types",
    "Node members after a node types reference",
    "an own declare const process in a .d.ts",
    "an own declare var process: any in a .d.ts",
    "an own declare global var process of the same shape",
    "a module-level declare const process in a backend file",
  ])("typechecks %s", name => {
    expect(results[name]).toEqual({ code: 0, output: "" });
  });

  test.each([
    "a wrong type on process.env",
    "a wrong type on process.env with node in types",
  ])("still fails %s", name => {
    expect(results[name].code).not.toBe(0);
    expect(results[name].output).toContain("TS2322");
  });
});
