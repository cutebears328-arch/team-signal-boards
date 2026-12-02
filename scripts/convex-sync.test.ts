import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chooseConvexTmpdir,
  spaceConvexTmpdir,
  type TmpdirDeps,
} from "./convex-sync";

let root: string;
let work: string;
let project: string;
let osTmp: string;
let deps: TmpdirDeps;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "convex-sync-"));
  work = join(root, "work");
  project = join(work, "viktor-spaces", "my-space");
  osTmp = join(root, "tmp");
  mkdirSync(project, { recursive: true });
  mkdirSync(osTmp);
  deps = {
    osTmpdir: osTmp,
    deviceOf: path =>
      existsSync(path) ? (path.startsWith(work) ? 1 : 2) : null,
  };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const shared = () => join(work, ".convex-tmp", "my-space");

describe("chooseConvexTmpdir", () => {
  test("an existing CONVEX_TMPDIR on the project's filesystem is kept as is", () => {
    const dir = join(work, ".convex-tmp", "my-space");
    mkdirSync(dir, { recursive: true });
    expect(chooseConvexTmpdir(project, dir, deps)).toEqual({});
  });

  test("a CONVEX_TMPDIR that does not exist yet is created", () => {
    const dir = join(project, "tmp", "convex");
    expect(chooseConvexTmpdir(project, dir, deps)).toEqual({
      note: `📁 Created CONVEX_TMPDIR ${dir}`,
    });
    expect(lstatSync(dir).isDirectory()).toBe(true);
  });

  test("unset, with the temp dir on another filesystem, uses the Space's shared dir", () => {
    const choice = chooseConvexTmpdir(project, undefined, deps);
    expect(choice.dir).toBe(shared());
    expect(choice.note).toContain("another filesystem");
    expect(lstatSync(shared()).mode & 0o7777).toBe(0o1777);
    expect(lstatSync(join(work, ".convex-tmp")).mode & 0o7777).toBe(0o1777);
  });

  test("unset, with the temp dir on the project's filesystem, changes nothing", () => {
    deps.osTmpdir = join(work, "tmp");
    mkdirSync(deps.osTmpdir);
    expect(chooseConvexTmpdir(project, undefined, deps)).toEqual({});
    expect(existsSync(join(work, ".convex-tmp"))).toBe(false);
  });

  test("a CONVEX_TMPDIR on another filesystem is replaced by the shared dir", () => {
    const choice = chooseConvexTmpdir(project, join(osTmp, "mine"), deps);
    expect(choice.dir).toBe(shared());
    expect(choice.note).toContain(`CONVEX_TMPDIR ${join(osTmp, "mine")}`);
  });

  test("a symlinked shared dir is refused and nothing changes", () => {
    mkdirSync(join(work, ".convex-tmp"));
    symlinkSync(osTmp, shared());
    expect(chooseConvexTmpdir(project, undefined, deps)).toEqual({});
  });

  test("outside viktor-spaces there is no shared dir to fall back to", () => {
    const elsewhere = join(work, "elsewhere");
    mkdirSync(elsewhere);
    expect(chooseConvexTmpdir(elsewhere, undefined, deps)).toEqual({});
    expect(spaceConvexTmpdir(elsewhere)).toBeNull();
  });

  test("a Livebase project gets the same fallback, since its CLI stages codegen the same way", () => {
    writeFileSync(join(project, "convex.json"), '{"livebase": {"version": 1}}');
    const fallback = join(work, ".convex-tmp", "my-space");
    expect(chooseConvexTmpdir(project, undefined, deps)).toEqual({
      dir: fallback,
      note: `🔧 the temp dir ${osTmp} is on another filesystem than the project; using CONVEX_TMPDIR=${fallback}`,
    });
    expect(lstatSync(fallback).isDirectory()).toBe(true);
  });

  test("a Livebase project keeps a CONVEX_TMPDIR on its filesystem", () => {
    writeFileSync(join(project, "convex.json"), '{"livebase": {"version": 1}}');
    const own = join(work, ".convex-tmp", "my-space");
    mkdirSync(own, { recursive: true });
    expect(chooseConvexTmpdir(project, own, deps)).toEqual({});
  });
});

describe("sync launches the Convex CLI", () => {
  function fakeCommand(dir: string, name: string, log: string) {
    const file = join(dir, name);
    writeFileSync(
      file,
      `#!/bin/sh\necho "${name} $* tmp=$CONVEX_TMPDIR" >> "${log}"\n`,
    );
    chmodSync(file, 0o755);
  }

  function runSync(extraPath: string, tmp: string) {
    const scripts = join(project, "scripts");
    mkdirSync(scripts, { recursive: true });
    for (const name of ["convex-sync.ts", "ensure-deps.ts"]) {
      copyFileSync(join(import.meta.dir, name), join(scripts, name));
    }
    return Bun.spawnSync(
      [
        process.execPath,
        join(scripts, "convex-sync.ts"),
        "--typecheck",
        "disable",
      ],
      {
        cwd: work,
        env: {
          ...process.env,
          PATH: `${extraPath}:${process.env.PATH}`,
          CONVEX_TMPDIR: tmp,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
  }

  test("runs bunx found through PATH, never the project's CLI by path, with CONVEX_TMPDIR", () => {
    const log = join(root, "calls.log");
    const wrappers = join(root, "relay-bin");
    const installed = join(project, "node_modules", ".bin");
    mkdirSync(wrappers);
    mkdirSync(installed, { recursive: true });
    fakeCommand(wrappers, "bunx", log);
    fakeCommand(installed, "convex", log);
    const tmp = join(project, "tmp", "convex");

    const run = runSync(wrappers, tmp);

    expect(run.exitCode).toBe(0);
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
      `bunx convex dev --once --typecheck disable tmp=${tmp}`,
    ]);
  });

  test("passes the CLI's exit code through", () => {
    const wrappers = join(root, "relay-bin");
    mkdirSync(wrappers);
    writeFileSync(join(wrappers, "bunx"), "#!/bin/sh\nexit 7\n");
    chmodSync(join(wrappers, "bunx"), 0o755);

    expect(runSync(wrappers, join(project, "tmp", "convex")).exitCode).toBe(7);
  });
});
