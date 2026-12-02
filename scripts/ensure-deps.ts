// Runs before node_modules is trusted, so it may import only runtime built-ins.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type DepsHealth =
  | { healthy: true }
  | { healthy: false; reason: string; linkTarget?: string };

// In a Viktor sandbox node_modules is a symlink into sandbox-local storage
// (/tmp/viktor-node-modules/<hash>/), which a sandbox restart wipes.
export function checkNodeModules(projectRoot: string): DepsHealth {
  const nodeModules = join(projectRoot, "node_modules");
  let isLink: boolean;
  try {
    isLink = lstatSync(nodeModules).isSymbolicLink();
  } catch {
    return { healthy: false, reason: "node_modules is missing" };
  }

  if (isLink) {
    const linkTarget = resolve(projectRoot, readlinkSync(nodeModules));
    if (!existsSync(linkTarget)) {
      return {
        healthy: false,
        reason: `node_modules links to ${linkTarget}, which no longer exists`,
        linkTarget,
      };
    }
  }

  if (!existsSync(join(nodeModules, ".bin", "vite"))) {
    return {
      healthy: false,
      reason: "node_modules/.bin/vite is missing (incomplete install)",
    };
  }
  return { healthy: true };
}

function bunInstall(projectRoot: string, frozen: boolean): boolean {
  // Same flags as the platform install (hoisted linker, frozen lockfile).
  const args = ["install", "--linker", "hoisted"];
  if (frozen) args.push("--frozen-lockfile");
  console.log(`📦 bun ${args.join(" ")}`);
  const result = spawnSync(process.execPath, args, {
    cwd: projectRoot,
    stdio: "inherit",
  });
  return result.status === 0;
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

// Same rule as the `convex` bin in the Livebase wrapper package.
export function isLivebaseProject(projectRoot: string): boolean {
  const config = readJson(join(projectRoot, "convex.json"));
  return config !== null && Object.hasOwn(config, "livebase");
}

// A Livebase project runs `convex` from the wrapper package vendored in
// vendor/; `bun add convex@…` swaps in the stock package, whose CLI has no
// deployment to talk to. Points package.json back at the wrapper and returns
// why a reinstall is needed, or null when nothing needs restoring.
export function restoreLivebaseConvex(projectRoot: string): string | null {
  if (!isLivebaseProject(projectRoot)) return null;
  const vendor = join(projectRoot, "vendor");
  const wrapper = existsSync(vendor)
    ? readdirSync(vendor)
        .filter(name => /^convex-livebase-.+\.tgz$/.test(name))
        .sort()
        .pop()
    : undefined;
  if (!wrapper) return null;
  const spec = `file:vendor/${wrapper}`;
  const pkgPath = join(projectRoot, "package.json");
  const pkg = readJson(pkgPath);
  if (!pkg) return null;
  const deps = (pkg.dependencies ?? {}) as Record<string, string>;
  if (deps.convex !== spec) {
    pkg.dependencies = { ...deps, convex: spec };
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    return `package.json no longer installs convex from ${spec}`;
  }
  const installed = readJson(
    join(projectRoot, "node_modules", "convex", "package.json"),
  );
  return installed && Object.hasOwn(installed, "livebase")
    ? null
    : "node_modules/convex is not the Livebase convex wrapper";
}

export function ensureDeps(projectRoot: string): boolean {
  const livebase = restoreLivebaseConvex(projectRoot);
  const health = checkNodeModules(projectRoot);
  if (health.healthy && livebase) {
    console.log(`🔧 ${livebase}; reinstalling dependencies...`);
    return bunInstall(projectRoot, false);
  }
  if (health.healthy) return true;

  console.log(`🔧 ${health.reason}; reinstalling dependencies...`);
  if (health.linkTarget && !existsSync(health.linkTarget)) {
    mkdirSync(health.linkTarget, { recursive: true });
    console.log(`📁 Recreated ${health.linkTarget}`);
  }
  if (!bunInstall(projectRoot, true)) {
    console.log(
      "⚠️  Frozen install failed (package.json and bun.lock disagree); retrying with a lockfile update.",
    );
    if (!bunInstall(projectRoot, false)) return false;
  }

  const after = checkNodeModules(projectRoot);
  if (!after.healthy) {
    console.error(`❌ Dependencies still broken: ${after.reason}`);
    return false;
  }
  console.log("✅ Dependencies restored");
  return true;
}

if (import.meta.main) {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  if (!ensureDeps(projectRoot)) {
    console.error(
      "❌ Could not restore node_modules. Run `deploy_app`, which resets and repairs the node_modules layout. Never delete node_modules or bun.lock.",
    );
    process.exit(1);
  }
}
