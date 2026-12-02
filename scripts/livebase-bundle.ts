// Bundles this template's backend code the way the Livebase deployer does,
// with Livebase's own alias map, so tests run the real handlers against
// Livebase's `convex/server`. Livebase's source sits beside the template in
// the zeta repo. A Space's own folder has none, so there the Livebase tests
// skip; in the template's CI a missing source fails them instead.
import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";

/** Livebase's exported app-bundle aliases, relative to its package root. */
export const LIVEBASE_ALIASES_FILE = "src/cli/app-aliases.ts";

const TEMPLATE_IN_REPO = [
  "frontend",
  "templates",
  "viktor-spaces",
  "base",
].join(sep);

/**
 * The Livebase package root to test against, or `null` to skip. Throws when
 * the tests must run (template CI sets VIKTOR_SPACES_TEMPLATE_CI=1, or the
 * template is run from its place in the repo) and the source is missing.
 */
export function livebaseSourceDir(templateRoot: string): string | null {
  const fromEnv = process.env.VIKTOR_SPACES_LIVEBASE_SOURCE;
  const dir = fromEnv
    ? resolve(fromEnv)
    : resolve(templateRoot, "../../../../spikes/livebase");
  if (existsSync(join(dir, LIVEBASE_ALIASES_FILE))) return dir;
  const required =
    process.env.VIKTOR_SPACES_TEMPLATE_CI === "1" ||
    Boolean(fromEnv) ||
    resolve(templateRoot).endsWith(TEMPLATE_IN_REPO);
  if (required) {
    throw new Error(
      `Livebase source not found: expected ${join(dir, LIVEBASE_ALIASES_FILE)}. ` +
        "Set VIKTOR_SPACES_LIVEBASE_SOURCE to the zeta repo's spikes/livebase.",
    );
  }
  return null;
}

/** The deployer's alias map, read from Livebase itself (never a copy). */
export async function livebaseAliases(
  dir: string,
): Promise<Record<string, string>> {
  const module = await import(
    pathToFileURL(join(dir, LIVEBASE_ALIASES_FILE)).href
  );
  const aliases = module.APP_BUNDLE_ALIASES as Record<string, string>;
  if (!aliases?.["convex/server"]) {
    throw new Error("Livebase exports no APP_BUNDLE_ALIASES for convex/server");
  }
  return aliases;
}

// What `convex codegen` writes for a Space; the deployer bundles it with the
// same aliases, so `convex/server` here is Livebase's.
const GENERATED: Record<string, string> = {
  "_generated/server": `
    import {
      actionGeneric, httpActionGeneric, queryGeneric, mutationGeneric,
      internalActionGeneric, internalMutationGeneric, internalQueryGeneric,
    } from "convex/server";
    export const query = queryGeneric;
    export const internalQuery = internalQueryGeneric;
    export const mutation = mutationGeneric;
    export const internalMutation = internalMutationGeneric;
    export const action = actionGeneric;
    export const internalAction = internalActionGeneric;
    export const httpAction = httpActionGeneric;
  `,
  "_generated/api": `
    import { anyApi } from "convex/server";
    export const api = anyApi;
    export const internal = anyApi;
  `,
};

/**
 * Bundle `entry` (module source, resolved from the template root) with
 * Livebase's aliases and import it. `convex/_generated/{server,api}` are
 * Convex codegen's output; `schema` replaces `convex/schema.ts` when given.
 */
export async function importLivebaseBundle(
  templateRoot: string,
  aliases: Record<string, string>,
  entry: string,
  schema?: string,
): Promise<Record<string, any>> {
  const convexDir = resolve(templateRoot, "convex");
  const virtual: Record<string, string> = { ...GENERATED };
  if (schema !== undefined) virtual.schema = schema;
  const plugin: Plugin = {
    name: "space-codegen",
    setup(b) {
      b.onResolve({ filter: /(schema|_generated\/(server|api))$/ }, args => {
        if (args.namespace === "space-codegen") return undefined;
        const target = resolve(args.resolveDir, args.path);
        for (const key of Object.keys(virtual)) {
          if (target === join(convexDir, key)) {
            return { path: key, namespace: "space-codegen" };
          }
        }
        return undefined;
      });
      b.onLoad({ filter: /.*/, namespace: "space-codegen" }, args => ({
        contents: virtual[args.path],
        loader: "ts",
        resolveDir: convexDir,
      }));
    },
  };
  const result = await build({
    absWorkingDir: templateRoot,
    stdin: { contents: entry, resolveDir: templateRoot, loader: "ts" },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    logLevel: "silent",
    alias: aliases,
    plugins: [plugin],
  });
  const code = result.outputFiles[0].text;
  return import(
    `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
  );
}
