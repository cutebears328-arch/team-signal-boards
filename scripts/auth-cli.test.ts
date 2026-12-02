import { describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = [
  "auth.ts",
  "preview-server.ts",
  "build-inputs.ts",
  "space-access-mode.ts",
];

describe("bun run test:auth", () => {
  test("builds and serves the app itself, and fails within seconds when it cannot", async () => {
    const root = mkdtempSync(join(tmpdir(), "test-auth-"));
    try {
      for (const file of SCRIPTS) {
        cpSync(join(projectRoot, "scripts", file), join(root, "scripts", file));
      }
      symlinkSync(
        join(projectRoot, "node_modules"),
        join(root, "node_modules"),
      );
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({
          type: "module",
          scripts: { build: "exit 3", "sync:build": "exit 3" },
        }),
      );
      const started = performance.now();
      const run = Bun.spawn(["bun", "run", "--bun", "scripts/auth.ts"], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, APP_URL: "http://127.0.0.1:9" },
      });
      const exitCode = await run.exited;
      const output = `${await new Response(run.stdout).text()}${await new Response(run.stderr).text()}`;
      expect(exitCode).toBe(1);
      expect(performance.now() - started).toBeLessThan(15_000);
      expect(output).toContain("`bun run sync:build` failed (exit 3)");
      expect(output).not.toContain("127.0.0.1:9/");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
