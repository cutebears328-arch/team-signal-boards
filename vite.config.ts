import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { defineConfig, loadEnv } from "vite";
import {
  browserProcessGuardPlugin,
  buildInputsStampPlugin,
} from "./scripts/build-inputs.ts";
import {
  builtAccessModePlugin,
  describeOverrides,
  descriptorBuildEnv,
  readDescriptorAuth,
} from "./scripts/space-access-mode.ts";

// A Livebase Space's deploy sets VITE_LIVEBASE_URL and installs the `livebase` package beside
// the template; a Convex checkout has no `livebase`, so its failed import only matters once the
// URL is set. The import runs at module load because `vite build --configLoader runner` closes
// its module runner before calling the config function. The specifier is a variable so
// type-checking a Convex checkout does not need the package.
const livebaseSpecifier = "livebase/vite";
const livebaseVite = await import(/* @vite-ignore */ livebaseSpecifier).then(
  module => ({ module }),
  (error: unknown) => ({ error }),
);

function livebasePlugin(url: string) {
  if ("error" in livebaseVite) throw livebaseVite.error;
  return livebaseVite.module.livebase(url);
}

export default defineConfig(async ({ mode }) => {
  const root = import.meta.dirname;
  const env = loadEnv(mode, root, "VITE_");
  const overrides = descriptorBuildEnv(readDescriptorAuth(root), env);
  const note = describeOverrides(overrides, env);
  if (note) console.log(note);
  // Vite gives variables already in process.env priority over .env files.
  Object.assign(process.env, overrides);

  return {
    plugins: [
      react(),
      tailwindcss(),
      browserProcessGuardPlugin(root),
      buildInputsStampPlugin(root),
      builtAccessModePlugin(root),
      ...(env.VITE_LIVEBASE_URL ? [livebasePlugin(env.VITE_LIVEBASE_URL)] : []),
    ],
    worker: {
      plugins: () => [browserProcessGuardPlugin(root)],
    },
    resolve: {
      alias: {
        "@": path.resolve(root, "src"),
      },
    },
  };
});
