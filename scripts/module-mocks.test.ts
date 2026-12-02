import { describe, expect, test } from "bun:test";
import {
  convexAuthReactMock,
  convexReactMock,
  functionReferences,
  generatedApiMock,
  generatedServerMock,
} from "./module-mocks";

const realConvexReact = { ...(await import("convex/react")) };
const realConvexAuthReact = { ...(await import("@convex-dev/auth/react")) };

describe("module mocks the template's tests share", () => {
  test("the convex/react mock exports every name the real module exports", () => {
    const mocked = convexReactMock(realConvexReact, {});
    const missing = Object.keys(realConvexReact).filter(
      name => !(name in mocked),
    );
    expect(missing).toEqual([]);
    expect(mocked.usePaginatedQuery).toBeDefined();
    expect(mocked.useConvex).toBeDefined();
  });

  test("every convex/react hook runs without a Convex provider", () => {
    const mocked = convexReactMock(realConvexReact, {});
    for (const [name, value] of Object.entries(mocked)) {
      if (!name.startsWith("use") || typeof value !== "function") continue;
      expect(() => value()).not.toThrow();
    }
    const paginated = (mocked.usePaginatedQuery as () => { results: [] })();
    expect(paginated.results).toEqual([]);
  });

  test("auth gates follow the overridden auth state", () => {
    const signedOut = convexReactMock(realConvexReact, {
      useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
    });
    const signedIn = convexReactMock(realConvexReact, {
      useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
    });
    type Gate = (props: { children: string }) => unknown;
    expect((signedOut.Authenticated as Gate)({ children: "app" })).toBeNull();
    expect((signedOut.Unauthenticated as Gate)({ children: "login" })).toBe(
      "login",
    );
    expect((signedIn.Authenticated as Gate)({ children: "app" })).toBe("app");
  });

  test("the auth react mock exports every name the real module exports", () => {
    const mocked = convexAuthReactMock(realConvexAuthReact, {});
    const missing = Object.keys(realConvexAuthReact).filter(
      name => !(name in mocked),
    );
    expect(missing).toEqual([]);
  });

  test("overrides win over the defaults", () => {
    const useQuery = () => "override";
    expect(convexReactMock(realConvexReact, { useQuery }).useQuery).toBe(
      useQuery,
    );
  });

  test("generated api references resolve for modules the test never named", () => {
    const known = Symbol("currentUser");
    const { api, internal, components } = generatedApiMock({
      api: { auth: { currentUser: known } },
    }) as Record<string, Record<string, Record<string, unknown>>>;
    expect(api.auth.currentUser).toBe(known);
    expect(api.tasks.list).toBeDefined();
    expect(api.tasks.list).toBe(api.tasks.list);
    expect(api.auth.somethingElse).toBeDefined();
    expect(String(api.tasks.list)).toBe("api.tasks.list");
    expect(internal.jobs.run).toBeDefined();
    expect(components.workpool.enqueue).toBeDefined();
    expect(Object.hasOwn(functionReferences(), "then")).toBe(false);
  });

  test("generated server builders cover every Convex function kind", () => {
    const server = generatedServerMock();
    for (const name of [
      "query",
      "internalQuery",
      "mutation",
      "internalMutation",
      "action",
      "internalAction",
      "httpAction",
    ]) {
      const builder = server[name] as (definition: unknown) => unknown;
      const definition = { handler: () => null };
      expect(builder(definition)).toBe(definition);
    }
  });
});
