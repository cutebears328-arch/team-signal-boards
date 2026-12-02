import { afterEach, expect, mock, test } from "bun:test";
import { createRequire } from "node:module";
import { ConvexProvider, useConvex } from "convex/react";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { MemoryRouter } from "react-router";

const CONVEX_URL = "https://happy-otter-123.convex.cloud";
let landing: () => ReactNode = () => <ClientProbe />;

const livebaseReact = Object.hasOwn(
  createRequire(import.meta.url)("convex/package.json"),
  "livebase",
);

function ClientProbe() {
  const client = useConvex();
  if (!client) return <p>client:none</p>;
  return <p>{`client:${client.url}`}</p>;
}

mock.module("../src/pages/PublicLandingPage", () => ({
  PublicLandingPage: () => landing(),
}));

async function renderPublic(label: string): Promise<string> {
  const { PublicAppRoutes } = (await import(
    `../src/auth/public/PublicAppRoutes.tsx?${label}`
  )) as typeof import("../src/auth/public/PublicAppRoutes");
  const stream = await renderToReadableStream(
    <MemoryRouter initialEntries={["/"]}>
      <PublicAppRoutes />
    </MemoryRouter>,
  );
  await stream.allReady;
  return await new Response(stream).text();
}

afterEach(() => {
  delete process.env.VITE_CONVEX_URL;
  delete process.env.VITE_LIVEBASE_URL;
  landing = () => <ClientProbe />;
});

test.skipIf(livebaseReact)(
  "public pages get no Convex client when no Convex URL is configured",
  async () => {
    delete process.env.VITE_CONVEX_URL;
    expect(await renderPublic("no-url")).toContain("client:none");
  },
);

test("public pages get the shared Convex client when a Convex URL is configured", async () => {
  process.env.VITE_CONVEX_URL = CONVEX_URL;
  const html = await renderPublic("with-url");
  const { convex } = await import("../src/auth/convexClient");
  expect(convex.url).toBe(CONVEX_URL);
  expect(html).toContain(`client:${CONVEX_URL}`);
});

test.skipIf(livebaseReact)(
  "a Livebase build keeps public pages as they are",
  async () => {
    process.env.VITE_CONVEX_URL = CONVEX_URL;
    process.env.VITE_LIVEBASE_URL = CONVEX_URL;
    expect(await renderPublic("livebase")).toContain("client:none");
  },
);

test("a public page that wraps itself in its own ConvexProvider keeps working", async () => {
  process.env.VITE_CONVEX_URL = CONVEX_URL;
  const { convex } = await import("../src/auth/convexClient");
  landing = () => (
    <ConvexProvider client={convex}>
      <ClientProbe />
    </ConvexProvider>
  );
  expect(await renderPublic("nested")).toContain(`client:${CONVEX_URL}`);
});
