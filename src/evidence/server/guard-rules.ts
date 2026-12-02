/**
 * Which module-level bindings are shared state (PQA-3201 A10 `shared_state`; FINAL §3.3
 * point 4): state one request leaves for the next that no reset can drop. A top-level
 * `let`/`var`; a top-level `new WeakRef/Array/Object/…` unless its type is
 * `ReadonlySet/ReadonlyMap/ReadonlyArray`, so writing it is a type error (the bench lint's
 * rule, eslint.config.mjs:27-38); a `new Set/Map/WeakSet/WeakMap` holding anything but
 * primitives, or one the module changes (`add`, `set`, `delete`, `clear`, an index write) or
 * lets leave (handed to a call, returned, held elsewhere, exported: S4b review); an empty `{}` or
 * `[]`; and a top-level literal that code in the module mutates, the gap that lint names. The registry's own `globalThis` binding is the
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
function mutatedRoots(source: ts.SourceFile, inFunctionsOnly = false): Set<string> {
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
  const visit = (node: ts.Node, inFunction: boolean) => {
    const counts = !inFunctionsOnly || inFunction;
    if (counts && ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) member(node.left);
    else if (counts && (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) member(node.operand);
    else if (counts && ts.isDeleteExpression(node)) member(node.expression);
    else if (counts && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const callee = node.expression;
      if (MUTATORS.has(callee.name.text)) add(root(callee.expression));
      const receiver = unwrap(callee.expression);
      if (ts.isIdentifier(receiver) && (receiver.text === "Object" || receiver.text === "Reflect") && OBJECT_WRITERS.has(callee.name.text) && node.arguments[0]) add(root(node.arguments[0]));
    }
    const inner = inFunction || isFunctionLike(node);
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, false);
  return out;
}

const isFunctionLike = (node: ts.Node): boolean =>
  ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node);

/** Bindings a function assigns (`x = …`, `x += …`, `x++`): a `let` assigned only at the top runs once, at initialization (orchestrator ruling 4). */
function assignedInFunctions(source: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const visit = (node: ts.Node, inFunction: boolean) => {
    if (inFunction) {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isIdentifier(unwrap(node.left))) out.add((unwrap(node.left) as ts.Identifier).text);
      if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) && ts.isIdentifier(unwrap(node.operand))) out.add((unwrap(node.operand) as ts.Identifier).text);
    }
    const inner = inFunction || isFunctionLike(node);
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, false);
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

/** Containers whose contents change only through their methods (S4b review, Fable precision). */
const CONTAINERS = new Set(["Set", "Map", "WeakSet", "WeakMap"]);

/** A primitive literal: a string, a number, a boolean, a template without substitutions, null. */
const primitiveLiteral = (node: ts.Expression): boolean => {
  const at = unwrap(node);
  return ts.isStringLiteralLike(at) || ts.isNumericLiteral(at) || at.kind === ts.SyntaxKind.TrueKeyword || at.kind === ts.SyntaxKind.FalseKeyword || at.kind === ts.SyntaxKind.NullKeyword || (ts.isPrefixUnaryExpression(at) && ts.isNumericLiteral(at.operand));
};

/**
 * A container's initializer that holds only primitives: none, an array literal of primitives, of
 * primitive pairs (a Map's entries), or a module constant array literal of primitives.
 */
function primitiveContents(init: ts.NewExpression, consts: ReadonlyMap<string, ts.Expression>): boolean {
  const arg = init.arguments?.[0];
  if (!arg) return true;
  let list = unwrap(arg);
  if (ts.isIdentifier(list)) {
    const held = consts.get(list.text);
    if (!held) return false;
    list = unwrap(held);
  }
  if (!ts.isArrayLiteralExpression(list)) return false;
  return list.elements.every((e) => primitiveLiteral(e) || (ts.isArrayLiteralExpression(unwrap(e)) && (unwrap(e) as ts.ArrayLiteralExpression).elements.every(primitiveLiteral)));
}

/**
 * Module bindings that leave the module's own reads: handed to a call or `new` (but a copy,
 * `Array.from(x)` or `new Set(x)`), returned, held in an object, an array or another binding,
 * assigned, or exported. A container that leaves can be changed where Peeps doesn't look.
 */
function escapedRoots(source: ts.SourceFile, names: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const visit = (node: ts.Node, parent: ts.Node | null) => {
    if (ts.isIdentifier(node) && names.has(node.text) && parent) {
      const p = parent;
      const read =
        ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === node) ||
        (ts.isPropertyAccessExpression(p) && p.name === node) ||
        (ts.isForOfStatement(p) && p.expression === node) ||
        (ts.isSpreadElement(p) && false) ||
        ts.isTypeOfExpression(p) ||
        (ts.isBinaryExpression(p) && (p.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword || p.operatorToken.kind === ts.SyntaxKind.InKeyword) && p.right === node) ||
        (ts.isVariableDeclaration(p) && p.name === node) ||
        ts.isTypeReferenceNode(p) || ts.isTypeQueryNode(p) || ts.isPropertyAssignment(p) && p.name === node;
      const copied =
        (ts.isCallExpression(p) && p.arguments[0] === node && p.expression.getText(source) === "Array.from") ||
        (ts.isNewExpression(p) && ts.isIdentifier(p.expression) && CONTAINERS.has(p.expression.text) && p.arguments?.[0] === node) ||
        (ts.isSpreadElement(p));
      if (!read && !copied) out.add(node.text);
    }
    // A declaration's own export: `export const X = …`, `export { X }`, `export default X`.
    if (ts.isVariableStatement(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) for (const d of node.declarationList.declarations) if (ts.isIdentifier(d.name) && names.has(d.name.text)) out.add(d.name.text);
    if (ts.isExportSpecifier(node)) {
      const local = (node.propertyName ?? node.name).text;
      if (names.has(local)) out.add(local);
    }
    if (ts.isExportAssignment(node) && ts.isIdentifier(unwrap(node.expression)) && names.has((unwrap(node.expression) as ts.Identifier).text)) out.add((unwrap(node.expression) as ts.Identifier).text);
    ts.forEachChild(node, (child) => visit(child, node));
  };
  visit(source, null);
  return out;
}

export function sharedBindings(source: ts.SourceFile, registrySlots: string | null): Set<string> {
  const shared = new Set<string>();
  const literals = new Set<string>();
  // Containers of primitives: shared only when something changes them or they leave the module (S4b review).
  const containers = new Set<string>();
  const lets = new Set<string>();
  const consts = new Map<string, ts.Expression>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
    for (const d of statement.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer && ts.isArrayLiteralExpression(unwrap(d.initializer))) consts.set(d.name.text, d.initializer);
  }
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
      // A `let`: shared when a function assigns it or changes what it holds; one set only at the top runs once.
      if (!constant) {
        lets.add(name);
        continue;
      }
      const init = declaration.initializer && unwrap(declaration.initializer);
      if (!init) continue;
      if (ts.isNewExpression(init)) {
        const made = madeClass(init);
        // Readonly by type, and holding only primitives: writing it, or anything in it, is a type error.
        const type = declaration.type;
        const readonly = type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && READONLY.test(type.typeName.text) && (type.typeArguments ?? []).every(primitiveType);
        if (CONTAINERS.has(made) && !readonly && primitiveContents(init, consts)) containers.add(name);
        else if (!IMMUTABLE.has(made) && !readonly) shared.add(name);
      } else if (ts.isCallExpression(init) && (ts.isArrowFunction(unwrap(init.expression)) || ts.isFunctionExpression(unwrap(init.expression)))) {
        // An IIFE: whatever it closes over lives as long as the module.
        shared.add(name);
      } else if ((ts.isObjectLiteralExpression(init) && init.properties.length === 0) || (ts.isArrayLiteralExpression(init) && init.elements.length === 0)) shared.add(name);
      else if (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) literals.add(name);
    }
  }
  if (literals.size > 0 || containers.size > 0 || lets.size > 0) {
    // Only what a function does: writes at the top of the module run once, at initialization (orchestrator ruling 4).
    const mutated = mutatedRoots(source, true);
    for (const name of mutated) if (literals.has(name) || containers.has(name) || lets.has(name)) shared.add(name);
  }
  if (lets.size > 0) for (const name of assignedInFunctions(source)) if (lets.has(name)) shared.add(name);
  if (containers.size > 0) {
    for (const name of escapedRoots(source, containers)) shared.add(name);
    // A constant array a container is built from, changed later, changes nothing in the container: it copied it.
  }
  return shared;
}
