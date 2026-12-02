import type { HttpRouter } from "convex/server";

/** Paths Convex Auth serves for sign-in; an app route may not claim them. */
export const SIGN_IN_PATH_PREFIXES = ["/api/auth", "/.well-known"] as const;

type RouteSpec = Parameters<HttpRouter["route"]>[0];

/** The one router method an app's `convex/appHttp.ts` gets. */
export interface AppHttpRouter {
  route(spec: RouteSpec): void;
}

function claimsSignIn(path: string): boolean {
  return SIGN_IN_PATH_PREFIXES.some(
    prefix => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/**
 * `router` as the app's routes see it: every route is added as asked unless
 * its path or prefix falls under sign-in, which throws when the module loads,
 * so the deploy fails instead of shadowing a sign-in route.
 */
export function appHttpRouter(
  router: Pick<HttpRouter, "route">,
): AppHttpRouter {
  return {
    route(spec) {
      const path = "path" in spec ? spec.path : spec.pathPrefix;
      if (claimsSignIn(path)) {
        throw new Error(
          `${path} belongs to sign-in; give this route another path in convex/appHttp.ts`,
        );
      }
      router.route(spec);
    },
  };
}
