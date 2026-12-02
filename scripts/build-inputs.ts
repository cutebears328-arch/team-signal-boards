// What a build reads, and the record each build leaves of which files those
// were. vite.config.ts and scripts/preview-server.ts both import this, so it
// may import only runtime built-ins.
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";

export const FRONTEND_BUILD_INPUTS = [
  "src",
  "public",
  "index.html",
  "vite.config.ts",
  "package.json",
  "tsconfig.json",
  "tsconfig.app.json",
  "tsconfig.node.json",
  "viktor.space.json",
  ".env.local",
  "scripts/space-access-mode.ts",
  "scripts/build-inputs.ts",
];
// The app's types come from Convex codegen, which only `sync` refreshes.
export const CONVEX_BUILD_INPUTS = ["convex"];
const UNWATCHED_DIRS = new Set(["_generated", "node_modules"]);
// Outside dist/, so it is never served or deployed.
const STAMP_PATH = join("tmp", "build-inputs.json");

export interface InputScan {
  files: string[];
  newer: string | null;
}

// Stops at the first file newer than `since`; `files` is complete only when
// none is.
export function scanInputs(
  root: string,
  inputs: string[],
  since = Number.POSITIVE_INFINITY,
): InputScan {
  const scan: InputScan = { files: [], newer: null };
  const visit = (path: string, isDirectory: boolean) => {
    if (scan.newer !== null) return;
    if (isDirectory) {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (entry.isDirectory() && UNWATCHED_DIRS.has(entry.name)) continue;
        visit(join(path, entry.name), entry.isDirectory());
      }
      return;
    }
    const file = relative(root, path);
    scan.files.push(file);
    if (since === Number.POSITIVE_INFINITY) return;
    try {
      if (statSync(path).mtimeMs > since) scan.newer = file;
    } catch {}
  };
  for (const input of inputs) {
    if (scan.newer !== null) break;
    const path = join(root, input);
    let isDirectory: boolean;
    try {
      isDirectory = statSync(path).isDirectory();
    } catch {
      continue;
    }
    visit(path, isDirectory);
  }
  return scan;
}

export function fileSetHash(files: string[]): string {
  return createHash("sha256")
    .update([...files].sort().join("\n"))
    .digest("hex");
}

export interface BuildInputsStamp {
  convex: string;
  frontend: string;
}

export function currentInputsStamp(root: string): BuildInputsStamp {
  return {
    convex: fileSetHash(scanInputs(root, CONVEX_BUILD_INPUTS).files),
    frontend: fileSetHash(scanInputs(root, FRONTEND_BUILD_INPUTS).files),
  };
}

function writeBuildInputsStamp(root: string, stamp: BuildInputsStamp): void {
  try {
    mkdirSync(join(root, "tmp"), { recursive: true });
    writeFileSync(join(root, STAMP_PATH), `${JSON.stringify(stamp)}\n`);
  } catch (error) {
    console.warn(`⚠️  Could not record ${STAMP_PATH}: ${error}`);
  }
}

// Vite plugin: records the input set a build started from once it is written.
export function buildInputsStampPlugin(root: string) {
  let stamp: BuildInputsStamp | undefined;
  return {
    name: "viktor-build-inputs-stamp",
    apply: "build" as const,
    buildStart() {
      stamp = currentInputsStamp(root);
    },
    writeBundle() {
      if (stamp) writeBuildInputsStamp(root, stamp);
    },
  };
}

export function buildInputsStampTime(root: string): number | undefined {
  try {
    return statSync(join(root, STAMP_PATH)).mtimeMs;
  } catch {
    return undefined;
  }
}

export function readBuildInputsStamp(root: string): BuildInputsStamp | null {
  try {
    const stamp = JSON.parse(readFileSync(join(root, STAMP_PATH), "utf8"));
    return typeof stamp?.convex === "string" &&
      typeof stamp?.frontend === "string"
      ? stamp
      : null;
  } catch {
    return null;
  }
}

type AstNode = {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
};

const NON_REFERENCE_KEYS: Record<string, string[]> = {
  MemberExpression: ["property"],
  Property: ["key"],
  MethodDefinition: ["key"],
  PropertyDefinition: ["key"],
  AccessorProperty: ["key"],
  TSAbstractMethodDefinition: ["key"],
  TSAbstractPropertyDefinition: ["key"],
  TSAbstractAccessorProperty: ["key"],
  ImportSpecifier: ["imported"],
  ExportSpecifier: ["exported"],
  ExportAllDeclaration: ["exported"],
  LabeledStatement: ["label"],
  BreakStatement: ["label"],
  ContinueStatement: ["label"],
  TSPropertySignature: ["key"],
  TSMethodSignature: ["key"],
  TSEnumMember: ["id"],
  TSQualifiedName: ["right"],
};

const TYPE_KEYS = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeArguments",
  "superTypeParameters",
  "implements",
]);

const TYPE_DECLARATIONS = new Set([
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
  "TSDeclareFunction",
]);

const FUNCTIONS = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const BLOCKS = new Set([
  "Program",
  "BlockStatement",
  "StaticBlock",
  "SwitchStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
]);

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AstNode).type === "string"
  );
}

function erasedAtRuntime(node: AstNode): boolean {
  return (
    TYPE_DECLARATIONS.has(node.type) ||
    node.declare === true ||
    node.importKind === "type" ||
    node.exportKind === "type"
  );
}

function bindingIdentifiers(pattern: unknown, out: AstNode[]) {
  if (!isNode(pattern)) return;
  if (pattern.type === "Identifier") out.push(pattern);
  else if (pattern.type === "ObjectPattern") {
    for (const property of pattern.properties as unknown[]) {
      bindingIdentifiers(
        isNode(property) && property.type === "Property"
          ? property.value
          : property,
        out,
      );
    }
  } else if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements as unknown[]) {
      bindingIdentifiers(element, out);
    }
  } else if (pattern.type === "RestElement") {
    bindingIdentifiers(pattern.argument, out);
  } else if (pattern.type === "AssignmentPattern") {
    bindingIdentifiers(pattern.left, out);
  } else if (pattern.type === "TSParameterProperty") {
    bindingIdentifiers(pattern.parameter, out);
  }
}

const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self"]);

const TRANSPARENT_EXPRESSIONS = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSInstantiationExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

function unwrapExpression(node: unknown): unknown {
  let current = node;
  while (isNode(current) && TRANSPARENT_EXPRESSIONS.has(current.type)) {
    current = current.expression;
  }
  return current;
}

function globalObjectOf(parent: AstNode, key: string): AstNode | null {
  const object = unwrapExpression(parent.object);
  return parent.type === "MemberExpression" &&
    key === "property" &&
    !parent.computed &&
    isNode(object) &&
    object.type === "Identifier" &&
    GLOBAL_OBJECTS.has(object.name as string)
    ? object
    : null;
}

function staticString(wrapped: unknown): string | null {
  const node = unwrapExpression(wrapped);
  if (!isNode(node)) return null;
  if (node.type === "Literal" && typeof node.value === "string")
    return node.value;
  const quasis = node.quasis as AstNode[] | undefined;
  if (
    node.type === "TemplateLiteral" &&
    (node.expressions as unknown[]).length === 0 &&
    quasis?.length === 1
  ) {
    return (quasis[0].value as { cooked: string | null }).cooked;
  }
  return null;
}

function memberPath(node: AstNode): string | null {
  if (node.type === "Identifier") return node.name as string;
  const object = unwrapExpression(node.object);
  const property = node.property;
  if (
    node.type !== "MemberExpression" ||
    node.computed ||
    !isNode(object) ||
    !isNode(property) ||
    property.type !== "Identifier"
  ) {
    return null;
  }
  const head = memberPath(object);
  return head === null ? null : `${head}.${property.name}`;
}

function processIdentifierOf(node: AstNode): AstNode | null {
  let current: unknown = node;
  while (isNode(current) && current.type === "MemberExpression") {
    const property = current.property;
    if (isNode(property) && property.name === "process") return property;
    current = unwrapExpression(current.object);
  }
  return isNode(current) && current.name === "process" ? current : null;
}

export const VITE_REPLACED = [
  "process.env.NODE_ENV",
  "globalThis.process.env.NODE_ENV",
];

function scopeRanges(scope: AstNode, from?: number): Array<[number, number]> {
  if (scope.type === "SwitchStatement") {
    const cases = scope.cases as AstNode[];
    return [[cases[0]?.start ?? scope.end, scope.end]];
  }
  if (scope.type === "ForInStatement" || scope.type === "ForOfStatement") {
    const right = scope.right as AstNode;
    return [
      [scope.start, right.start],
      [right.end, scope.end],
    ];
  }
  if (scope.type === "ForStatement") {
    return [[from ?? scope.start, scope.end]];
  }
  return [[scope.start, scope.end]];
}

export function processReferences(
  program: unknown,
  replaced: Iterable<string> = VITE_REPLACED,
): number[] {
  const replacedPaths = new Set(replaced);
  const localScopes = new Map<string, Array<[number, number]>>();
  const deferredScopes = new Map<string, Array<[number, number]>>();
  const bindings = new Set<AstNode>();
  const replacedReferences = new Set<AstNode>();
  const candidates: Array<{
    start: number;
    name: string;
    at: number;
    fnStart: number;
  }> = [];
  const declare = (pattern: unknown, scope: AstNode, from?: number) => {
    const identifiers: AstNode[] = [];
    bindingIdentifiers(pattern, identifiers);
    for (const identifier of identifiers) {
      bindings.add(identifier);
      const name = identifier.name as string;
      if (name === "process" || GLOBAL_OBJECTS.has(name)) {
        localScopes.set(name, [
          ...(localScopes.get(name) ?? []),
          ...scopeRanges(scope, from),
        ]);
        if (from !== undefined) {
          deferredScopes.set(name, [
            ...(deferredScopes.get(name) ?? []),
            [scope.start, scope.end],
          ]);
        }
      }
    }
  };
  const visit = (
    node: unknown,
    parent: AstNode | null,
    key: string,
    fn: AstNode | null,
    block: AstNode | null,
  ) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, parent, key, fn, block);
      return;
    }
    if (!isNode(node) || erasedAtRuntime(node)) return;
    const innerFn =
      node.type === "Program" ||
      node.type === "StaticBlock" ||
      FUNCTIONS.has(node.type)
        ? node
        : fn;
    const innerBlock =
      BLOCKS.has(node.type) || FUNCTIONS.has(node.type) ? node : block;
    const fnStart = innerFn && FUNCTIONS.has(innerFn.type) ? innerFn.start : -1;
    if (node.type === "VariableDeclaration" && innerFn && innerBlock) {
      const scope =
        node.kind !== "var"
          ? innerBlock
          : FUNCTIONS.has(innerFn.type) && isNode(innerFn.body)
            ? innerFn.body
            : innerFn;
      for (const declarator of node.declarations as AstNode[]) {
        declare(
          declarator.id,
          scope,
          scope.type === "ForStatement" ? declarator.end : undefined,
        );
      }
    } else if (
      (node.type === "FunctionDeclaration" ||
        node.type === "ClassDeclaration" ||
        node.type === "TSEnumDeclaration" ||
        node.type === "TSModuleDeclaration") &&
      block
    ) {
      declare(node.id, block);
    } else if (node.type === "ImportDeclaration" && block) {
      for (const specifier of node.specifiers as AstNode[]) {
        if (specifier.importKind !== "type") declare(specifier.local, block);
      }
    } else if (node.type === "CatchClause") {
      declare(node.param, node);
    }
    if (node.type === "FunctionExpression" || node.type === "ClassExpression") {
      declare(node.id, node);
    }
    if (FUNCTIONS.has(node.type)) {
      for (const param of node.params as unknown[]) declare(param, node);
    }
    if (node.type === "ExportNamedDeclaration" && node.source) {
      for (const specifier of node.specifiers as AstNode[]) {
        if (isNode(specifier.local)) bindings.add(specifier.local);
      }
    }
    if (node.type === "MemberExpression" && node.computed) {
      const object = unwrapExpression(node.object);
      const property = node.property as AstNode;
      if (
        isNode(object) &&
        object.type === "Identifier" &&
        GLOBAL_OBJECTS.has(object.name as string) &&
        staticString(property) === "process"
      ) {
        candidates.push({
          start: property.start,
          name: object.name as string,
          at: object.start,
          fnStart,
        });
      }
    }
    const pattern = unwrapExpression(
      node.type === "VariableDeclarator" ? node.id : node.left,
    );
    const source = unwrapExpression(
      node.type === "VariableDeclarator" ? node.init : node.right,
    );
    if (
      (node.type === "VariableDeclarator" ||
        node.type === "AssignmentPattern" ||
        (node.type === "AssignmentExpression" && node.operator === "=")) &&
      isNode(pattern) &&
      pattern.type === "ObjectPattern" &&
      isNode(source) &&
      source.type === "Identifier" &&
      GLOBAL_OBJECTS.has(source.name as string)
    ) {
      for (const property of pattern.properties as AstNode[]) {
        const propertyKey = property.key;
        if (
          property.type === "Property" &&
          isNode(propertyKey) &&
          (!property.computed && propertyKey.type === "Identifier"
            ? propertyKey.name
            : staticString(propertyKey)) === "process"
        ) {
          candidates.push({
            start: propertyKey.start,
            name: source.name as string,
            at: source.start,
            fnStart,
          });
        }
      }
    }
    if (node.type === "MemberExpression") {
      const path = memberPath(node);
      const identifier =
        path && replacedPaths.has(path) && processIdentifierOf(node);
      if (identifier) replacedReferences.add(identifier);
    }
    if (
      node.type === "Identifier" &&
      node.name === "process" &&
      parent &&
      !bindings.has(node) &&
      !replacedReferences.has(node)
    ) {
      const object = globalObjectOf(parent, key);
      if (object) {
        candidates.push({
          start: node.start,
          name: object.name as string,
          at: object.start,
          fnStart,
        });
      } else if (
        !(NON_REFERENCE_KEYS[parent.type]?.includes(key) && !parent.computed)
      ) {
        candidates.push({
          start: node.start,
          name: "process",
          at: node.start,
          fnStart,
        });
      }
    }
    for (const [childKey, child] of Object.entries(node)) {
      if (childKey !== "type" && !TYPE_KEYS.has(childKey)) {
        visit(child, node, childKey, innerFn, innerBlock);
      }
    }
  };
  visit(program, null, "", null, null);
  return candidates
    .filter(
      ({ name, at, fnStart }) =>
        !(localScopes.get(name) ?? []).some(
          ([from, to]) => at >= from && at < to,
        ) &&
        !(deferredScopes.get(name) ?? []).some(
          ([from, to]) => fnStart >= from && at < to,
        ),
    )
    .map(({ start }) => start)
    .filter((start, index, starts) => starts.indexOf(start) === index);
}

const SOURCE = /\.[cm]?[jt]sx?$/;

function lineAndColumn(code: string, offset: number): string {
  const before = code.slice(0, offset).split("\n");
  return `${before.length}:${before[before.length - 1].length + 1}`;
}

interface GuardContext {
  parse(code: string, options: { lang: "js" | "jsx" | "ts" | "tsx" }): unknown;
  error(message: string): never;
}

export function browserProcessGuardPlugin(root: string) {
  let replaced = VITE_REPLACED;
  return {
    name: "viktor-browser-process-guard",
    enforce: "pre" as const,
    configResolved(config: { define?: Record<string, unknown> }) {
      replaced = [...VITE_REPLACED, ...Object.keys(config.define ?? {})];
    },
    transform: {
      filter: {
        id: { include: /\.[cm]?[jt]sx?(?:\?|$)/, exclude: /node_modules/ },
        code: "process",
      },
      handler(this: GuardContext, code: string, id: string) {
        const file = id.split("?")[0];
        const path = relative(root, file);
        if (
          path.startsWith("..") ||
          path.split(sep).includes("node_modules") ||
          !SOURCE.test(file) ||
          !code.includes("process")
        ) {
          return null;
        }
        const lang = file.slice(file.lastIndexOf(".") + 1).replace(/^[cm]/, "");
        const references = processReferences(
          this.parse(code, { lang: lang as "js" | "jsx" | "ts" | "tsx" }),
          replaced,
        );
        if (references.length === 0) return null;
        const where = references
          .slice(0, 3)
          .map(offset => `${path}:${lineAndColumn(code, offset)}`)
          .join(", ");
        this.error(
          `${where}: \`process\` does not exist in the browser, so this page would crash. Read build-time values with import.meta.env.VITE_*, or keep this code in convex/.`,
        );
      },
    },
  };
}
