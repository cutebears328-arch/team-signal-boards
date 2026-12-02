// critical: runs before node_modules is trusted, so import only built-ins and local scripts
import { spawnSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type TmpdirChoice = { dir?: string; note?: string };

export type TmpdirDeps = {
  osTmpdir: string;
  deviceOf: (path: string) => number | null;
};

function deviceOf(path: string): number | null {
  try {
    return statSync(path).dev;
  } catch {
    return null;
  }
}

// critical: must match the agent shell's dir and stay outside the Space tree, which git and deploy read
export function spaceConvexTmpdir(projectRoot: string): string | null {
  const spaces = dirname(projectRoot);
  if (basename(spaces) !== "viktor-spaces") return null;
  return join(dirname(spaces), ".convex-tmp", basename(projectRoot));
}

// critical: sticky and world-writable because every sandbox user shares these dirs
function ensureSharedDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {}
  try {
    mkdirSync(path);
    chmodSync(path, 0o1777);
  } catch {}
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function ensureDir(path: string): void {
  try {
    mkdirSync(path, { recursive: true });
  } catch {}
}

export function chooseConvexTmpdir(
  projectRoot: string,
  requested: string | undefined,
  deps: TmpdirDeps = { osTmpdir: tmpdir(), deviceOf },
): TmpdirChoice {
  const project = deps.deviceOf(projectRoot);
  if (project === null) return {};

  let problem: string;
  if (requested) {
    const dir = resolve(requested);
    const existed = deps.deviceOf(dir) !== null;
    if (!existed) ensureDir(dir);
    const device = deps.deviceOf(dir);
    if (device === project) {
      return existed ? {} : { note: `📁 Created CONVEX_TMPDIR ${dir}` };
    }
    problem =
      device === null
        ? `CONVEX_TMPDIR ${dir} could not be created`
        : `CONVEX_TMPDIR ${dir} is on another filesystem than the project`;
  } else {
    if (deps.deviceOf(deps.osTmpdir) === project) return {};
    problem = `the temp dir ${deps.osTmpdir} is on another filesystem than the project`;
  }

  const fallback = spaceConvexTmpdir(projectRoot);
  if (
    !fallback ||
    !ensureSharedDir(dirname(fallback)) ||
    !ensureSharedDir(fallback) ||
    deps.deviceOf(fallback) !== project
  ) {
    return {};
  }
  return {
    dir: fallback,
    note: `🔧 ${problem}; using CONVEX_TMPDIR=${fallback}`,
  };
}

if (import.meta.main) {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const choice = chooseConvexTmpdir(projectRoot, process.env.CONVEX_TMPDIR);
  if (choice.note) console.log(choice.note);
  const env = choice.dir
    ? { ...process.env, CONVEX_TMPDIR: choice.dir }
    : process.env;
  const result = spawnSync(
    "bunx",
    ["convex", "dev", "--once", ...process.argv.slice(2)],
    { stdio: "inherit", env },
  );
  process.exit(result.status ?? 1);
}
