import type { ReactNode } from "react";

type Exports = Record<string, unknown>;
type AuthState = { isAuthenticated: boolean; isLoading: boolean };
type Definition = (definition: unknown) => unknown;

const passthrough: Definition = definition => definition;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export function functionReferences(
  known: Record<string, unknown> = {},
  path = "api",
): Record<string, unknown> {
  const children = new Map<string, unknown>();
  return new Proxy(known, {
    get(target, key) {
      if (typeof key === "symbol") return Reflect.get(target, key);
      if (key === "then") return undefined;
      if (key === "toString" || key === "toJSON" || key === "valueOf") {
        return () => path;
      }
      if (!children.has(key)) {
        const value = Reflect.get(target, key);
        children.set(
          key,
          value === undefined || isPlainObject(value)
            ? functionReferences(value ?? {}, `${path}.${key}`)
            : value,
        );
      }
      return children.get(key);
    },
  });
}

export function generatedApiMock(known: {
  api?: Record<string, unknown>;
  internal?: Record<string, unknown>;
  components?: Record<string, unknown>;
}): Exports {
  return {
    api: functionReferences(known.api, "api"),
    internal: functionReferences(known.internal, "internal"),
    components: functionReferences(known.components, "components"),
  };
}

export function generatedServerMock(overrides: Exports = {}): Exports {
  return {
    query: passthrough,
    internalQuery: passthrough,
    mutation: passthrough,
    internalMutation: passthrough,
    action: passthrough,
    internalAction: passthrough,
    httpAction: passthrough,
    ...overrides,
  };
}

function withHookStubs(real: Exports): Exports {
  return Object.fromEntries(
    Object.keys(real).map(name => [
      name,
      name.startsWith("use") ? () => undefined : real[name],
    ]),
  );
}

const convexClientStub = {
  query: async () => null,
  mutation: async () => null,
  action: async () => null,
  watchQuery: () => ({
    onUpdate: () => () => {},
    localQueryResult: () => undefined,
  }),
};

export function convexReactMock(real: Exports, overrides: Exports): Exports {
  const auth = (overrides.useConvexAuth ??
    (() => ({ isAuthenticated: false, isLoading: false }))) as () => AuthState;
  const passChildren = ({ children }: { children?: ReactNode }) =>
    children ?? null;
  return {
    ...withHookStubs(real),
    useQuery: () => undefined,
    useQueries: () => ({}),
    usePaginatedQuery: () => ({
      results: [],
      status: "LoadingFirstPage",
      isLoading: true,
      loadMore: () => {},
    }),
    usePreloadedQuery: () => undefined,
    useMutation: () => async () => null,
    useAction: () => async () => null,
    useConvex: () => convexClientStub,
    useConvexAuth: auth,
    useConvexConnectionState: () => ({
      hasInflightRequests: false,
      isWebSocketConnected: true,
      hasEverConnected: true,
      connectionCount: 1,
      connectionRetries: 0,
      inflightMutations: 0,
      inflightActions: 0,
    }),
    ConvexProvider: passChildren,
    ConvexProviderWithAuth: passChildren,
    Authenticated: ({ children }: { children?: ReactNode }) => {
      const state = auth();
      return state.isAuthenticated && !state.isLoading ? children : null;
    },
    Unauthenticated: ({ children }: { children?: ReactNode }) => {
      const state = auth();
      return !state.isAuthenticated && !state.isLoading ? children : null;
    },
    AuthLoading: ({ children }: { children?: ReactNode }) =>
      auth().isLoading ? children : null,
    ...overrides,
  };
}

export function convexAuthReactMock(
  real: Exports,
  overrides: Exports,
): Exports {
  return {
    ...withHookStubs(real),
    ConvexAuthProvider: ({ children }: { children?: ReactNode }) =>
      children ?? null,
    useAuthActions: () => ({
      signIn: async () => ({ signingIn: false }),
      signOut: async () => {},
    }),
    useAuthToken: () => null,
    ...overrides,
  };
}

export function convexAuthServerMock(
  real: Exports,
  overrides: Exports,
): Exports {
  return { ...real, ...overrides };
}
