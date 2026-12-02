/**
 * Which module-level bindings are shared state (PQA-3201 A10 `shared_state`; FINAL §3.3
 * point 4): state one request leaves for the next that no reset can drop. A top-level
 * `let`/`var`; a top-level `new Map/Set/WeakMap/WeakSet/WeakRef/Array/Object` unless its type
 * is `ReadonlySet/ReadonlyMap/ReadonlyArray`, so writing it is a type error (the bench lint's
 * rule, eslint.config.mjs:27-38); an empty `{}` or `[]`; and a top-level literal that code in
 * the module mutates, the gap that lint names. The registry's own `globalThis` binding is the
 * store, not shared state: it is excluded.
 */
import ts from "typescript";

/** Classes whose instances hold no state anyone can change. Any other `new` at top level is shared. */
export const IMMUTABLE = new Set(["RegExp", "TextEncoder", "TextDecoder", "Intl.Collator", "Intl.DateTimeFormat", "Intl.NumberFormat", "Intl.PluralRules", "Intl.RelativeTimeFormat", "Intl.ListFormat", "Intl.Segmenter"]);
const READONLY = /^Readonly(?:Set|Map|Array)$/;
const PRIMITIVE_TYPES = new Set([ts.SyntaxKind.StringKeyword, ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.BooleanKeyword, ts.SyntaxKind.BigIntKeyword, ts.SyntaxKind.SymbolKeyword]);

/**
 * An element type that can't hold a changeable value: anything but an object type literal, an
 * array or tuple, or a built-in container. A named type alias is taken as what it usually is
 * in a constant's element type, a branded or union string: read without type resolution.
 */
const CONTAINER_TYPES = /^(?:Map|Set|WeakMap|WeakSet|Array|Record|object|Object)$/;
const primitiveType = (type: ts.TypeNode): boolean =>
  PRIMITIVE_TYPES.has(type.kind) ||
  ts.isLiteralTypeNode(type) ||
  (ts.isUnionTypeNode(type) && type.types.every(primitiveType)) ||
  (ts.isIntersectionTypeNode(type) && type.types.some(primitiveType)) ||
  (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !CONTAINER_TYPES.test(type.typeName.text) && !READONLY.test(type.typeName.text));
const MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set", "add", "delete", "clear"]);
const OBJECT_WRITERS = new Set(["assign", "defineProperty", "defineProperties", "setPrototypeOf"]);

const unwrap = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current) || ts.isTypeAssertionExpression(current)) current = current.expression;
  return current;
};

/** The identifier a member chain starts from: `totals` in `totals.a.b[0]`. */
function root(node: ts.Expression): string | null {
  let current = unwrap(node);
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) current = unwrap(current.expression);
  return ts.isIdentifier(current) ? current.text : null;
}

/**
 * A write through a member of a binding: `x.a = …`, `x[k]++`, `delete x.a`, `x.push(…)`,
 * `Object.assign(x, …)`, through any alias of it in the module (`const t = x; t.a++`).
 */
function mutatedRoots(source: ts.SourceFile): Set<string> {
  const aliases = new Map<string, string>();
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isIdentifier(unwrap(node.initializer))) aliases.set(node.name.text, (unwrap(node.initializer) as ts.Identifier).text);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const original = (name: string): string => {
    const seen = new Set<string>();
    let current = name;
    while (aliases.has(current) && !seen.has(current)) {
      seen.add(current);
      current = aliases.get(current)!;
    }
    return current;
  };
  const out = new Set<string>();
  const add = (name: string | null) => {
    if (name) out.add(original(name));
  };
  const member = (node: ts.Expression) => {
    const target = unwrap(node);
    if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return;
    add(root(target));
  };
  const visit = (node: ts.Node) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) member(node.left);
    else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) member(node.operand);
    else if (ts.isDeleteExpression(node)) member(node.expression);
    else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const callee = node.expression;
      if (MUTATORS.has(callee.name.text)) add(root(callee.expression));
      const receiver = unwrap(callee.expression);
      if (ts.isIdentifier(receiver) && (receiver.text === "Object" || receiver.text === "Reflect") && OBJECT_WRITERS.has(callee.name.text) && node.arguments[0]) add(root(node.arguments[0]));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** `as const`: readonly at every level of the literal, where `Readonly…` and `Object.freeze` are only at its top. */
export function constAssertion(decl: ts.VariableDeclaration): boolean {
  let init = decl.initializer;
  while (init && (ts.isParenthesizedExpression(init) || ts.isSatisfiesExpression(init))) init = init.expression;
  return !!init && ts.isAsExpression(init) && ts.isTypeReferenceNode(init.type) && ts.isIdentifier(init.type.typeName) && init.type.typeName.text === "const";
}

/** Evidence a module constant can't change: a `Readonly…`/`readonly` type, `as const`, `Object.freeze`. */
export function immutableEvidence(decl: ts.VariableDeclaration): boolean {
  const type = decl.type;
  if (type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && /^Readonly/.test(type.typeName.text)) return true;
  if (type && ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.ReadonlyKeyword) return true;
  if (constAssertion(decl)) return true;
  const call = decl.initializer && unwrap(decl.initializer);
  return !!call && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression) && call.expression.expression.text === "Object" && call.expression.name.text === "freeze";
}

/** The class a `new` makes: `Map`, `Intl.NumberFormat`. */
export const madeClass = (init: ts.NewExpression): string =>
  ts.isIdentifier(init.expression) ? init.expression.text : ts.isPropertyAccessExpression(init.expression) && ts.isIdentifier(init.expression.expression) ? `${init.expression.expression.text}.${init.expression.name.text}` : "";

export function sharedBindings(source: ts.SourceFile, registrySlots: string | null): Set<string> {
  const shared = new Set<string>();
  const literals = new Set<string>();
  for (const statement of source.statements) {
    // A class with a static field holding something changeable: the class is shared state.
    if (ts.isClassDeclaration(statement) && statement.name) {
      const statics = statement.members.some((m) => ts.isPropertyDeclaration(m) && (ts.getModifiers(m) ?? []).some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword) && m.initializer && !ts.isLiteralExpression(unwrap(m.initializer)) && !ts.isNoSubstitutionTemplateLiteral(unwrap(m.initializer)));
      if (statics) shared.add(statement.name.text);
      continue;
    }
    if (!ts.isVariableStatement(statement)) continue;
    const list = statement.declarationList;
    const constant = (list.flags & ts.NodeFlags.Const) !== 0;
    for (const declaration of list.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      const name = declaration.name.text;
      if (name === registrySlots) continue;
      if (!constant) {
        shared.add(name);
        continue;
      }
      const init = declaration.initializer && unwrap(declaration.initializer);
      if (!init) continue;
      if (ts.isNewExpression(init)) {
        const made = madeClass(init);
        // Readonly by type, and holding only primitives: writing it, or anything in it, is a type error.
        const type = declaration.type;
        const readonly = type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && READONLY.test(type.typeName.text) && (type.typeArguments ?? []).every(primitiveType);
        if (!IMMUTABLE.has(made) && !readonly) shared.add(name);
      } else if (ts.isCallExpression(init) && (ts.isArrowFunction(unwrap(init.expression)) || ts.isFunctionExpression(unwrap(init.expression)))) {
        // An IIFE: whatever it closes over lives as long as the module.
        shared.add(name);
      } else if ((ts.isObjectLiteralExpression(init) && init.properties.length === 0) || (ts.isArrayLiteralExpression(init) && init.elements.length === 0)) shared.add(name);
      else if (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) literals.add(name);
    }
  }
  if (literals.size > 0) for (const name of mutatedRoots(source)) if (literals.has(name)) shared.add(name);
  return shared;
}
