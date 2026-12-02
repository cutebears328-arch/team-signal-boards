import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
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
  checkNodeModules,
  isLivebaseProject,
  restoreLivebaseConvex,
} from "./ensure-deps";

let root: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ensure-deps-"));
  project = join(root, "project");
  mkdirSync(project);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function populate(dir: string): void {
  mkdirSync(join(dir, ".bin"), { recursive: true });
  writeFileSync(join(dir, ".bin", "vite"), "");
}

describe("checkNodeModules", () => {
  test("a plain, complete node_modules directory is healthy", () => {
    populate(join(project, "node_modules"));
    expect(checkNodeModules(project)).toEqual({ healthy: true });
  });

  test("a symlink into a complete target is healthy", () => {
    const target = join(root, "viktor-node-modules", "abc", "node_modules");
    populate(target);
    symlinkSync(target, join(project, "node_modules"));
    expect(checkNodeModules(project)).toEqual({ healthy: true });
  });

  test("a missing node_modules needs an install", () => {
    const health = checkNodeModules(project);
    expect(health.healthy).toBe(false);
    expect(health).not.toHaveProperty("linkTarget");
  });

  test("a dangling symlink reports its target so it can be recreated", () => {
    const target = join(root, "viktor-node-modules", "gone", "node_modules");
    symlinkSync(target, join(project, "node_modules"));
    expect(checkNodeModules(project)).toEqual({
      healthy: false,
      reason: `node_modules links to ${target}, which no longer exists`,
      linkTarget: target,
    });
  });

  test("a relative symlink resolves against the project", () => {
    const target = join(root, "store", "node_modules");
    symlinkSync("../store/node_modules", join(project, "node_modules"));
    const health = checkNodeModules(project);
    expect(health.healthy).toBe(false);
    if (!health.healthy) expect(health.linkTarget).toBe(target);
  });

  test("a symlink into an empty target needs an install", () => {
    const target = join(root, "viktor-node-modules", "empty", "node_modules");
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(project, "node_modules"));
    expect(checkNodeModules(project)).toEqual({
      healthy: false,
      reason: "node_modules/.bin/vite is missing (incomplete install)",
    });
  });

  test("an install without vite is incomplete", () => {
    mkdirSync(join(project, "node_modules", "react"), { recursive: true });
    const health = checkNodeModules(project);
    expect(health.healthy).toBe(false);
    if (!health.healthy) expect(health.reason).toContain(".bin/vite");
  });
});

describe("restoreLivebaseConvex", () => {
  const WRAPPER = "convex-livebase-1.47.0-1bfaf91d5013.tgz";

  function livebaseProject(convexSpec: string, installed: object | null): void {
    writeFileSync(
      join(project, "convex.json"),
      JSON.stringify({ livebase: { version: 1 } }),
    );
    mkdirSync(join(project, "vendor"));
    writeFileSync(join(project, "vendor", WRAPPER), "");
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ dependencies: { convex: convexSpec, react: "^19" } }),
    );
    populate(join(project, "node_modules"));
    if (installed) {
      mkdirSync(join(project, "node_modules", "convex"));
      writeFileSync(
        join(project, "node_modules", "convex", "package.json"),
        JSON.stringify(installed),
      );
    }
  }

  test("a project without the marker is left alone", () => {
    writeFileSync(join(project, "convex.json"), JSON.stringify({ node: {} }));
    expect(isLivebaseProject(project)).toBe(false);
    expect(restoreLivebaseConvex(project)).toBeNull();
    rmSync(join(project, "convex.json"));
    expect(isLivebaseProject(project)).toBe(false);
  });

  test("an installed wrapper needs nothing", () => {
    livebaseProject(`file:vendor/${WRAPPER}`, { name: "convex", livebase: {} });
    expect(isLivebaseProject(project)).toBe(true);
    expect(restoreLivebaseConvex(project)).toBeNull();
  });

  test("`bun add convex@…` is undone in package.json", () => {
    livebaseProject("^1.50.0", { name: "convex", version: "1.50.0" });
    expect(restoreLivebaseConvex(project)).toContain("package.json");
    const pkg = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
    expect(pkg.dependencies).toEqual({
      convex: `file:vendor/${WRAPPER}`,
      react: "^19",
    });
  });

  test("a stock convex in node_modules needs a reinstall", () => {
    livebaseProject(`file:vendor/${WRAPPER}`, { name: "convex" });
    expect(restoreLivebaseConvex(project)).toBe(
      "node_modules/convex is not the Livebase convex wrapper",
    );
  });

  test("without a vendored wrapper there is nothing to restore from", () => {
    livebaseProject("^1.50.0", null);
    rmSync(join(project, "vendor", WRAPPER));
    expect(restoreLivebaseConvex(project)).toBeNull();
  });
});
