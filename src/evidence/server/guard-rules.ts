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

const CONTAINERS = new Set(["Map", "Set", "WeakMap", "WeakSet", "WeakRef", "Array", "Object"]);
const READONLY = /^Readonly(?:Set|Map|Array)$/;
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

/** A write through a member of a binding: `x.a = …`, `x[k]++`, `delete x.a`, `x.push(…)`, `Object.assign(x, …)`. */
function mutatedRoots(source: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const member = (node: ts.Expression) => {
    const target = unwrap(node);
    if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return;
    const name = root(target);
    if (name) out.add(name);
  };
  const visit = (node: ts.Node) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) member(node.left);
    else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) member(node.operand);
    else if (ts.isDeleteExpression(node)) member(node.expression);
    else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const callee = node.expression;
      if (MUTATORS.has(callee.name.text)) {
        const name = root(callee.expression);
        if (name) out.add(name);
      }
      const receiver = unwrap(callee.expression);
      if (ts.isIdentifier(receiver) && (receiver.text === "Object" || receiver.text === "Reflect") && OBJECT_WRITERS.has(callee.name.text) && node.arguments[0]) {
        const name = root(node.arguments[0]);
        if (name) out.add(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

export function sharedBindings(source: ts.SourceFile, registrySlots: string | null): Set<string> {
  const shared = new Set<string>();
  const literals = new Set<string>();
  for (const statement of source.statements) {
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
      if (ts.isNewExpression(init) && ts.isIdentifier(init.expression) && CONTAINERS.has(init.expression.text)) {
        const type = declaration.type;
        const readonly = type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && READONLY.test(type.typeName.text);
        if (!readonly) shared.add(name);
      } else if ((ts.isObjectLiteralExpression(init) && init.properties.length === 0) || (ts.isArrayLiteralExpression(init) && init.elements.length === 0)) shared.add(name);
      else if (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) literals.add(name);
    }
  }
  if (literals.size > 0) for (const name of mutatedRoots(source)) if (literals.has(name)) shared.add(name);
  return shared;
}
