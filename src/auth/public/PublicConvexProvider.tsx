import { ConvexProvider } from "convex/react";
import type { ReactNode } from "react";
import { convex } from "@/auth/convexClient";

export function PublicConvexProvider({ children }: { children: ReactNode }) {
  return <ConvexProvider client={convex}>{children}</ConvexProvider>;
}
