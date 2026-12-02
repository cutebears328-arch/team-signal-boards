import { Route } from "react-router";
import { DashboardPage, LandingPage, SettingsPage } from "@/pages";

/**
 * The app's own pages. This file belongs to the app: add, rename or remove
 * routes here, never in the managed route files. Sign-in, sign-up and the
 * Viktor sign-in return stay in `AuthenticatedAppRoutes.tsx`.
 */

/** Pages anyone can open, inside `PublicLayout`. */
export function publicAppRoutes() {
  return <Route path="/" element={<LandingPage />} />;
}

/** Signed-in pages, behind the sign-in guard inside `AppLayout`. */
export function signedInAppRoutes() {
  return (
    <>
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="/settings" element={<SettingsPage />} />
    </>
  );
}
