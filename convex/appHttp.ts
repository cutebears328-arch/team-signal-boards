import type { AppHttpRouter } from "./appHttpGuard";

/**
 * The app's own web routes (webhooks and the like). This file belongs to the
 * app: register routes on `http` here, never in `convex/http.ts`. Paths under
 * `/api/auth` and `/.well-known` belong to sign-in and are refused.
 */
export function addAppHttpRoutes(_http: AppHttpRouter): void {}
