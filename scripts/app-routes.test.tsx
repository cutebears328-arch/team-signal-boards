import { describe, expect, it, mock } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { appHttpRouter } from "../convex/appHttpGuard";

describe("the app's own web routes", () => {
  const handler = (() => new Response("ok")) as never;

  it("adds a route outside sign-in as asked", () => {
    const route = mock(() => {});
    appHttpRouter({ route }).route({
      path: "/hooks/stripe",
      method: "POST",
      handler,
    });
    expect(route).toHaveBeenCalledTimes(1);
  });

  it.each([
    "/api/auth",
    "/api/auth/callback/viktor",
    "/.well-known/jwks.json",
  ])("refuses %s, which sign-in serves", path => {
    const route = mock(() => {});
    expect(() =>
      appHttpRouter({ route }).route({ path, method: "GET", handler }),
    ).toThrow("belongs to sign-in");
    expect(route).not.toHaveBeenCalled();
  });

  it("refuses a prefix over sign-in", () => {
    const route = mock(() => {});
    expect(() =>
      appHttpRouter({ route }).route({
        pathPrefix: "/api/auth/",
        method: "GET",
        handler,
      }),
    ).toThrow("belongs to sign-in");
  });

  it("keeps a lookalike path outside sign-in", () => {
    const route = mock(() => {});
    appHttpRouter({ route }).route({
      path: "/api/authors",
      method: "GET",
      handler,
    });
    expect(route).toHaveBeenCalledTimes(1);
  });
});

describe("the app's own page list", () => {
  it("renders an app page through the fragment the managed routes take", () => {
    const pages = () => (
      <>
        <Route path="/board" element={<p>board</p>} />
        <Route path="/reports" element={<p>reports</p>} />
      </>
    );
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/reports"]}>
        <Routes>
          <Route path="/login" element={<p>login</p>} />
          {pages()}
        </Routes>
      </MemoryRouter>,
    );
    expect(html).toBe("<p>reports</p>");
  });
});
