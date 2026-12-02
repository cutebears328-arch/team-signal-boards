import { createAccountFromCredentialsImpl } from "../../node_modules/@convex-dev/auth/dist/server/implementation/mutations/createAccountFromCredentials.js";
import { retrieveAccountWithCredentialsImpl } from "../../node_modules/@convex-dev/auth/dist/server/implementation/mutations/retrieveAccountWithCredentials.js";
import { userOAuthImpl } from "../../node_modules/@convex-dev/auth/dist/server/implementation/mutations/userOAuth.js";

type Row = Record<string, unknown> & { _id: string };
type Predicate = (row: Row) => boolean;
class FakeQuery {
  constructor(private readonly rows: Row[]) {}

  withIndex(
    _name: string,
    build: (q: { eq: (field: string, value: unknown) => unknown }) => unknown,
  ) {
    const pairs: [string, unknown][] = [];
    const q = {
      eq(field: string, value: unknown) {
        pairs.push([field, value]);
        return q;
      },
    };
    build(q);
    return new FakeQuery(
      this.rows.filter(row => pairs.every(([f, value]) => row[f] === value)),
    );
  }

  filter(
    build: (q: {
      field: (name: string) => (row: Row) => unknown;
      neq: (a: unknown, b: unknown) => Predicate;
    }) => Predicate,
  ) {
    const read = (operand: unknown, row: Row) =>
      typeof operand === "function"
        ? (operand as (row: Row) => unknown)(row)
        : operand;
    const predicate = build({
      field: name => row => row[name],
      neq: (a, b) => row => read(a, row) !== read(b, row),
    });
    return new FakeQuery(this.rows.filter(predicate));
  }

  async take(n: number) {
    return this.rows.slice(0, n);
  }

  async first() {
    return this.rows[0] ?? null;
  }

  async collect() {
    return [...this.rows];
  }

  async unique() {
    if (this.rows.length > 1) throw new Error("not unique");
    return this.rows[0] ?? null;
  }
}

export class FakeDb {
  readonly tables = new Map<string, Row[]>();
  writes = 0;
  private next = 0;

  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }

  seed(table: string, doc: Record<string, unknown>): string {
    const _id = `${table}:${++this.next}`;
    this.rows(table).push({ ...doc, _id });
    return _id;
  }

  async get(id: string) {
    for (const rows of this.tables.values()) {
      const row = rows.find(candidate => candidate._id === id);
      if (row) return row;
    }
    return null;
  }

  async insert(table: string, doc: Record<string, unknown>) {
    this.writes += 1;
    return this.seed(table, doc);
  }

  async patch(id: string, fields: Record<string, unknown>) {
    this.writes += 1;
    const row = await this.get(id);
    if (!row) throw new Error(`no row ${id}`);
    Object.assign(row, fields);
  }

  async delete(id: string) {
    this.writes += 1;
    for (const rows of this.tables.values()) {
      const index = rows.findIndex(candidate => candidate._id === id);
      if (index >= 0) rows.splice(index, 1);
    }
  }

  query(table: string) {
    return new FakeQuery(this.rows(table));
  }

  user(id: string) {
    return this.rows("users").find(row => row._id === id);
  }

  viktorAccount(viktorUserId: string) {
    return this.rows("authAccounts").find(
      row =>
        row.provider === "viktor" && row.providerAccountId === viktorUserId,
    );
  }
}

export const viktorProvider = {
  id: "viktor",
  type: "oauth",
  allowDangerousEmailAccountLinking: true,
};
export const providerOrThrow = (id: string) => {
  if (id !== "viktor") throw new Error(`unknown provider ${id}`);
  return viktorProvider;
};

export function storeCtx(db: FakeDb) {
  return { db, auth: { getUserIdentity: async () => null } };
}

export function runStore(db: FakeDb, args: Record<string, unknown>) {
  const { type, ...rest } = args;
  const impl =
    type === "createAccountFromCredentials"
      ? createAccountFromCredentialsImpl
      : type === "retrieveAccountWithCredentials"
        ? retrieveAccountWithCredentialsImpl
        : type === "userOAuth"
          ? userOAuthImpl
          : null;
  if (impl === null) throw new Error(`unexpected store call ${String(type)}`);
  return (impl as (...args: unknown[]) => Promise<unknown>)(
    storeCtx(db),
    rest,
    providerOrThrow,
    {},
  );
}
