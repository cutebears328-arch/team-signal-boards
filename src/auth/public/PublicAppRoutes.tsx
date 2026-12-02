import { lazy, type ReactNode, Suspense } from "react";
import { Navigate, Outlet, Route, Routes } from "react-router";
import { PublicHeader } from "@/components/PublicHeader";
import { PublicLandingPage } from "@/pages/PublicLandingPage";

const convexProvider =
  import.meta.env.VITE_CONVEX_URL && !import.meta.env.VITE_LIVEBASE_URL
    ? import("./PublicConvexProvider")
    : null;
const PublicConvexProvider = convexProvider
  ? lazy(() =>
      convexProvider.then(module => ({ default: module.PublicConvexProvider })),
    )
  : null;

function PublicBackend({ children }: { children: ReactNode }) {
  if (!PublicConvexProvider) return <>{children}</>;
  return (
    <Suspense fallback={null}>
      <PublicConvexProvider>{children}</PublicConvexProvider>
    </Suspense>
  );
}

function PublicShell() {
  return (
    <div className="min-h-screen flex flex-col">
      <PublicHeader />
      <main className="flex-1 flex flex-col">
        <Outlet />
      </main>
    </div>
  );
}

export function PublicAppRoutes() {
  return (
    <PublicBackend>
      <Routes>
        <Route element={<PublicShell />}>
          <Route path="/" element={<PublicLandingPage />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </PublicBackend>
  );
}
