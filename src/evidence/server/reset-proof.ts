/**
 * The total-reset proof (PQA-3201 A10; S4b review, Fable action-proof review): an allowlist.
 * One narrow shape counts as a total reset, and anything else isn't, with a reason. Pure: it
 * reads syntax trees the caller parsed (no parent pointers), and never the file system.
 *
 * - The reset function's body is one top-level `for (const k of <keys of the registry binding>)`
 *   loop, beside nothing but `const out = []` before it and `return out` after it. The loop's body
 *   is an optional `const name = Symbol.keyFor(k)`, an optional prefix filter
 *   `if (!name?.startsWith(PREFIX)) continue;`, `delete slots[k];` and an optional
 *   `out.push(...)`. The keys are `Object.getOwnPropertySymbols` or `Reflect.ownKeys` of the
 *   registry binding itself; `Object.keys`/`getOwnPropertyNames` only when every fill key is a string.
 *   The key's name fits the keys (review Fable final B3): `Symbol.keyFor(k)` or `k.description` over
 *   Symbol keys, `String(k)` over string keys only (`String(sym)` is `"Symbol(…)"`, which no prefix
 *   starts with; `Symbol.keyFor` of a string throws). `PREFIX` is the module's constant, which no
 *   parameter or local of the reset may shadow.
 * - Every fill of a registry slot, in every registry module, is keyed
 *   `Symbol.for(PREFIX + param)` (or a string `PREFIX + param`) with `PREFIX` a string constant of
 *   that module, or `Symbol.for(param)` (prefix ""). Any other key makes the prefix set unknown.
 * - No process state outside a detected registry: no `globalThis.X` write, no `global` alias,
 *   no `globalThis` bound any other way.
 * - The reset call is a top-level statement of a module-level function's own body (an
 *   expression statement, a declaration or the returned answer, awaited or not), under nothing
 *   conditional, in no closure or callback; before it only an `if (…) return <error answer>` (status
 *   400 or more in the response's init) or `if (…) throw …` in a route handler, and nothing that
 *   answers or throws in any other function.
 */
import ts from "typescript";

const unwrap = (node: ts.Expression): ts.Expression => {
  let at = node;
  while (ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isNonNullExpression(at) || ts.isTypeAssertionExpression(at) || ts.isSatisfiesExpression(at)) at = at.expression;
  return at;
};
const isFunctionLike = (node: ts.Node): boolean => ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node);
const short = (source: ts.SourceFile, node: ts.Node) => node.getText(source).split("\n")[0]!.slice(0, 60);
const isIdent = (node: ts.Node | undefined, name: string) => !!node && ts.isIdentifier(node) && node.text === name;

/** The nodes from `root` down to `target`'s parent (parsed sources carry no parent pointers). */
export function ancestorsOf(root: ts.Node, target: ts.Node): ts.Node[] {
  const path: ts.Node[] = [];
  let at: ts.Node | undefined = root;
  while (at && at !== target) {
    path.push(at);
    let next: ts.Node | undefined;
    ts.forEachChild(at, (child) => {
      if (!next && child.pos <= target.pos && target.end <= child.end) next = child;
    });
    at = next;
  }
  return at === target ? path : [];
}

/**
 * `over`: which keys the loop visits (`Object.getOwnPropertySymbols` only Symbols, `Object.keys` only strings,
 * `Reflect.ownKeys` both); `named`: the form the key's name takes (`Symbol.keyFor`/`.description` a Symbol's,
 * `String()` a string's), null with no name read. Both must fit every fill's key kind (`store-reach.ts`, Fable B3/B5):
 * a Symbol loop visits no string slot, `String(sym)` is `"Symbol(…)"` and starts with no prefix, `Symbol.keyFor` of a
 * string throws and `.description` of one is undefined.
 */
export type ResetShape = { prefix: string; over: "symbols" | "strings" | "all"; named: "symbol" | "string" | null } | { notTotal: string };

/**
 * Whether a registry function is the total reset's shape, and its prefix filter ("" for none):
 * `keys` is "symbol" when it iterates only Symbol keys' forms that see them, "any" for string forms.
 */
export function resetShape(source: ts.SourceFile, fn: ts.FunctionLikeDeclaration, slots: string, strings: ReadonlyMap<string, string>): ResetShape {
  const body = fn.body;
  if (!body || !ts.isBlock(body)) return { notTotal: "its body isn't a block Peeps can read" };
  const locals = new Set<string>();
  let loop: ts.ForOfStatement | null = null;
  for (const statement of body.statements) {
    if (!loop && ts.isVariableStatement(statement) && statement.declarationList.declarations.every((d) => ts.isIdentifier(d.name) && d.initializer && ts.isArrayLiteralExpression(unwrap(d.initializer)) && (unwrap(d.initializer) as ts.ArrayLiteralExpression).elements.length === 0)) {
      for (const d of statement.declarationList.declarations) locals.add((d.name as ts.Identifier).text);
      continue;
    }
    if (!loop && ts.isForOfStatement(statement)) {
      loop = statement;
      continue;
    }
    if (loop && ts.isReturnStatement(statement) && returnsLocal(statement.expression, locals)) continue;
    return { notTotal: `it does more than drop its slots: ${short(source, statement)}` };
  }
  if (!loop) return { notTotal: "no loop over the registry's keys at its top level" };
  // `for (const k of Object.getOwnPropertySymbols(slots))`, the registry binding itself.
  const init = loop.initializer;
  if (!ts.isVariableDeclarationList(init) || init.declarations.length !== 1 || !ts.isIdentifier(init.declarations[0]!.name) || loop.awaitModifier) return { notTotal: "its loop variable isn't one plain name" };
  const key = (init.declarations[0]!.name as ts.Identifier).text;
  const over = unwrap(loop.expression);
  if (!ts.isCallExpression(over) || over.arguments.length !== 1 || !isIdent(unwrap(over.arguments[0]!), slots)) return { notTotal: `it iterates something other than the registry's own keys: ${short(source, over)}` };
  const callee = over.expression.getText(source);
  const visits = callee === "Reflect.ownKeys" ? "all" : callee === "Object.getOwnPropertySymbols" ? "symbols" : callee === "Object.keys" || callee === "Object.getOwnPropertyNames" ? "strings" : null;
  if (visits === null) return { notTotal: `it iterates the registry with ${callee}, which Peeps doesn't read` };
  // The loop's body: [const name = Symbol.keyFor(k)] [if (!name?.startsWith(PREFIX)) continue;] delete slots[k]; [out.push(...)]
  const statements = ts.isBlock(loop.statement) ? [...loop.statement.statements] : [loop.statement];
  let i = 0;
  let named: string | null = null;
  let form: "symbol" | "string" | null = null;
  const first = statements[i];
  if (first && ts.isVariableStatement(first) && first.declarationList.declarations.length === 1) {
    const d = first.declarationList.declarations[0]!;
    const value = d.initializer && unwrap(d.initializer);
    const read = value ? keyName(value, key) : null;
    if (ts.isIdentifier(d.name) && read !== null) {
      named = d.name.text;
      form = read;
      i++;
    }
  }
  let prefix = "";
  const filter = statements[i];
  if (filter && ts.isIfStatement(filter)) {
    // The names that aren't the module's constant here: the reset's own parameters, its key and the key's name.
    // Every name a parameter binds, destructured ones included (`{ PREFIX }`, `[PREFIX]`, `{ scope: PREFIX }`; Fable re-check B5).
    const shadowing = new Set([...fn.parameters.flatMap((p) => boundNames(p.name)), key, ...(named === null ? [] : [named])]);
    const p = prefixFilter(filter, key, named, strings, shadowing);
    if (p === null) return { notTotal: `it drops its slots only on a condition: ${short(source, filter)}` };
    if ("notTotal" in p) return { notTotal: p.notTotal };
    prefix = p.prefix;
    form ??= p.form;
    i++;
  }
  const drop = statements[i];
  if (!drop || !ts.isExpressionStatement(drop) || !ts.isDeleteExpression(unwrap(drop.expression))) return { notTotal: `its loop doesn't drop each key first thing: ${drop ? short(source, drop) : "nothing"}` };
  const target = unwrap((unwrap(drop.expression) as ts.DeleteExpression).expression);
  if (!ts.isElementAccessExpression(target) || !isIdent(unwrap(target.expression), slots) || !isIdent(unwrap(target.argumentExpression), key)) return { notTotal: `its loop drops something other than the key it iterates: ${short(source, drop)}` };
  i++;
  for (const rest of statements.slice(i)) {
    if (ts.isExpressionStatement(rest) && pushesLocal(unwrap(rest.expression), locals)) continue;
    return { notTotal: `its loop does more than drop: ${short(source, rest)}` };
  }
  return { prefix, over: visits, named: form };
}

/** The names a binding declares: an identifier, or every leaf of an object or array pattern. */
function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => (ts.isBindingElement(element) ? boundNames(element.name) : []));
}

/** The key's name and its form: `Symbol.keyFor(k)` or `k.description` name a Symbol, `String(k)` a string; null for anything else. */
function keyName(value: ts.Expression, key: string): "symbol" | "string" | null {
  if (ts.isCallExpression(value) && value.arguments.length === 1 && isIdent(unwrap(value.arguments[0]!), key)) {
    const callee = value.expression;
    if (ts.isPropertyAccessExpression(callee) && isIdent(callee.expression, "Symbol") && callee.name.text === "keyFor") return "symbol";
    return isIdent(callee, "String") ? "string" : null;
  }
  return ts.isPropertyAccessExpression(value) && isIdent(unwrap(value.expression), key) && value.name.text === "description" ? "symbol" : null;
}

/**
 * `if (!X?.startsWith(PREFIX)) continue;` where X is the key's name: the prefix, null for any other
 * condition, or why the prefix can't be read (`PREFIX` shadowed by a parameter or the loop's own names).
 */
function prefixFilter(filter: ts.IfStatement, key: string, named: string | null, strings: ReadonlyMap<string, string>, shadowing: ReadonlySet<string>): { prefix: string; form: "symbol" | "string" | null } | { notTotal: string } | null {
  if (filter.elseStatement) return null;
  const then = ts.isBlock(filter.thenStatement) && filter.thenStatement.statements.length === 1 ? filter.thenStatement.statements[0]! : filter.thenStatement;
  if (!ts.isContinueStatement(then) || then.label) return null;
  const test = unwrap(filter.expression);
  if (!ts.isPrefixUnaryExpression(test) || test.operator !== ts.SyntaxKind.ExclamationToken) return null;
  const call = unwrap(test.operand);
  if (!ts.isCallExpression(call) || call.arguments.length !== 1 || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== "startsWith") return null;
  const subject = unwrap(call.expression.expression);
  const form = named !== null && isIdent(subject, named) ? null : keyName(subject, key);
  if (!((named !== null && isIdent(subject, named)) || form !== null)) return null;
  const arg = unwrap(call.arguments[0]!);
  if (ts.isStringLiteralLike(arg)) return { prefix: arg.text, form };
  if (ts.isIdentifier(arg)) {
    if (shadowing.has(arg.text)) return { notTotal: `its prefix ${arg.text} is a parameter or a local of the reset, not the module's constant` };
    const prefix = strings.get(arg.text);
    return prefix === undefined ? null : { prefix, form };
  }
  return null;
}

const returnsLocal = (value: ts.Expression | undefined, locals: ReadonlySet<string>): boolean => {
  if (!value) return true;
  const at = unwrap(value);
  if (ts.isArrayLiteralExpression(at) && at.elements.length === 0) return true;
  if (ts.isIdentifier(at)) return locals.has(at.text);
  return ts.isCallExpression(at) && at.arguments.length === 0 && ts.isPropertyAccessExpression(at.expression) && at.expression.name.text === "sort" && ts.isIdentifier(unwrap(at.expression.expression)) && locals.has((unwrap(at.expression.expression) as ts.Identifier).text);
};

/** `out.push(<an expression with no call but a string method>)` on a local array. */
function pushesLocal(value: ts.Expression, locals: ReadonlySet<string>): boolean {
  if (!ts.isCallExpression(value) || !ts.isPropertyAccessExpression(value.expression) || value.expression.name.text !== "push") return false;
  const on = unwrap(value.expression.expression);
  if (!ts.isIdentifier(on) || !locals.has(on.text)) return false;
  let clean = true;
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && !(ts.isPropertyAccessExpression(n.expression) && ["slice", "substring", "toString"].includes(n.expression.name.text))) clean = false;
    if (isFunctionLike(n) || ts.isNewExpression(n) || ts.isAwaitExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment)) clean = false;
    if (clean) ts.forEachChild(n, visit);
  };
  for (const arg of value.arguments) visit(arg);
  return clean;
}

export type RegistryFills = { fills: Array<{ prefix: string; key: "symbol" | "string" }> } | { unknown: string };

/**
 * A globalThis binding used only as a client cache (the Next idiom, `globalForDb.conn ??= …`):
 * each property `P` is read only as `g.P ?? <client>` and written once, as `g.P = b` with `b` a
 * module constant `g.P ?? <client>`, or as `g.P ??= <client>`; `<client>` is a call or `new` of a
 * known store client (`isClient`: A9's database, HTTP and queue client packages). It caches a
 * handle to a store, not test state, so it holds no slot a reset must drop. Anything else (an
 * emitter, a map, a second write, a delete, a write through it) isn't one.
 */
export function clientCache(source: ts.SourceFile, slots: string, isClient: (callee: ts.Expression) => boolean): boolean {
  const client = (value: ts.Expression | undefined): boolean => {
    const at = value && unwrap(value);
    return !!at && (ts.isCallExpression(at) || ts.isNewExpression(at)) && isClient(at.expression);
  };
  // `const b = g.P ?? <client>` at the top: the binding a write may store.
  const cached = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
    for (const d of statement.declarationList.declarations) {
      const init = d.initializer && unwrap(d.initializer);
      if (ts.isIdentifier(d.name) && init && ts.isBinaryExpression(init) && init.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && client(init.right)) {
        const left = unwrap(init.left);
        if (ts.isPropertyAccessExpression(left) && isIdent(unwrap(left.expression), slots)) cached.set(d.name.text, left.name.text);
      }
    }
  }
  const writes = new Map<string, number>();
  let ok = true;
  let uses = 0;
  const visit = (node: ts.Node, parent: ts.Node | null) => {
    if (!ok) return;
    if (ts.isVariableDeclaration(node) && isIdent(node.name, slots)) {
      if (node.initializer) ts.forEachChild(node.initializer, (c) => visit(c, node));
      return;
    }
    if (ts.isTypeNode(node)) return;
    if (ts.isPropertyAccessExpression(node) && isIdent(unwrap(node.expression), slots)) {
      uses++;
      const property = node.name.text;
      const p = parent;
      if (p && ts.isBinaryExpression(p) && p.left === node && p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
        if (!client(p.right)) ok = false;
      } else if (p && ts.isBinaryExpression(p) && p.left === node && p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken) {
        if (!client(p.right)) ok = false;
        writes.set(property, (writes.get(property) ?? 0) + 1);
      } else if (p && ts.isBinaryExpression(p) && p.left === node && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const value = unwrap(p.right);
        if (!ts.isIdentifier(value) || cached.get(value.text) !== property) ok = false;
        writes.set(property, (writes.get(property) ?? 0) + 1);
      } else ok = false;
      return;
    }
    // Any other use of the binding, `(g as any).P` included: not the shape.
    if (isIdent(node, slots)) {
      ok = false;
      return;
    }
    ts.forEachChild(node, (c) => visit(c, node));
  };
  visit(source, null);
  return ok && uses > 0 && [...writes.values()].every((n) => n === 1);
}

/**
 * Every fill of the registry's slots in its module, and its key's prefix: `Symbol.for(PREFIX + p)`,
 * `Symbol.for(p)` (prefix ""), or a string `PREFIX + p`, with `PREFIX` a string constant of this
 * module and `p` a parameter of the filling function, directly or through one local. Any other use
 * of the registry binding than a fill, a read, a drop, an `in` test or its keys being iterated
 * makes the set unknown.
 */
export function registryFills(source: ts.SourceFile, slots: string, strings: ReadonlyMap<string, string>, isClient: (callee: ts.Expression) => boolean = () => false): RegistryFills {
  // A client cache holds no slot (`clientCache`).
  if (clientCache(source, slots, isClient)) return { fills: [] };
  const fills: Array<{ prefix: string; key: "symbol" | "string" }> = [];
  let unknown: string | null = null;
  const fail = (why: string) => {
    unknown ??= why;
  };
  const visit = (node: ts.Node, fn: ts.FunctionLikeDeclaration | null) => {
    if (unknown !== null) return;
    if (isFunctionLike(node)) {
      ts.forEachChild(node, (c) => visit(c, node as ts.FunctionLikeDeclaration));
      return;
    }
    // The binding itself.
    if (ts.isVariableDeclaration(node) && isIdent(node.name, slots)) {
      if (node.initializer) ts.forEachChild(node.initializer, (c) => visit(c, fn));
      return;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      const left = unwrap(node.left);
      if (ts.isElementAccessExpression(left) && isIdent(unwrap(left.expression), slots)) {
        const fill = fillKey(source, left.argumentExpression, fn, strings);
        if (!fill) return fail(`a registry slot filled with a key Peeps can't read: ${short(source, node)}`);
        fills.push(fill);
        visit(left.argumentExpression, fn);
        visit(node.right, fn);
        return;
      }
    }
    if (ts.isIdentifier(node) && node.text === slots) return fail(`the registry used another way: ${short(source, node)}`);
    if (ts.isElementAccessExpression(node) && isIdent(unwrap(node.expression), slots)) {
      // A read or a drop of one slot.
      visit(node.argumentExpression, fn);
      return;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && isIdent(unwrap(node.right), slots)) {
      visit(node.left, fn);
      return;
    }
    if (ts.isCallExpression(node) && node.arguments.length === 1 && isIdent(unwrap(node.arguments[0]!), slots) && ["Object.getOwnPropertySymbols", "Reflect.ownKeys", "Object.keys", "Object.getOwnPropertyNames"].includes(node.expression.getText(source))) return;
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name) && node.name.text === slots) {
      visit(node.expression, fn);
      return;
    }
    ts.forEachChild(node, (c) => visit(c, fn));
  };
  visit(source, null);
  return unknown !== null ? { unknown } : { fills };
}

function fillKey(source: ts.SourceFile, keyExpr: ts.Expression, fn: ts.FunctionLikeDeclaration | null, strings: ReadonlyMap<string, string>): { prefix: string; key: "symbol" | "string" } | null {
  if (!fn) return null;
  const params = new Set(fn.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : [])));
  let expr = unwrap(keyExpr);
  // Through one local: `const key = Symbol.for(PREFIX + name)`.
  if (ts.isIdentifier(expr) && !params.has(expr.text)) {
    const decls: ts.VariableDeclaration[] = [];
    const find = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && isIdent(n.name, (expr as ts.Identifier).text)) decls.push(n);
      if (n === fn || !isFunctionLike(n)) ts.forEachChild(n, find);
    };
    find(fn);
    if (decls.length !== 1 || !decls[0]!.initializer) return null;
    expr = unwrap(decls[0]!.initializer);
  }
  const prefixed = (value: ts.Expression): string | null => {
    const v = unwrap(value);
    if (ts.isIdentifier(v)) return params.has(v.text) ? "" : null;
    if (ts.isBinaryExpression(v) && v.operatorToken.kind === ts.SyntaxKind.PlusToken && ts.isIdentifier(unwrap(v.right)) && params.has((unwrap(v.right) as ts.Identifier).text)) {
      const left = unwrap(v.left);
      if (ts.isIdentifier(left)) return strings.get(left.text) ?? null;
    }
    return null;
  };
  if (ts.isCallExpression(expr) && expr.expression.getText(source) === "Symbol.for" && expr.arguments.length === 1) {
    const prefix = prefixed(expr.arguments[0]!);
    return prefix === null ? null : { prefix, key: "symbol" };
  }
  const prefix = prefixed(expr);
  return prefix === null ? null : { prefix, key: "string" };
}

/**
 * Process state outside a detected registry in one file: a `globalThis` (or `global`) property
 * written, bound to anything but a detected registry's binding, or the `global` alias at all.
 */
export function outsideState(source: ts.SourceFile, registrySlots: string | null): string | null {
  let found: string | null = null;
  // A file that declares its own `global` (a local, a parameter, an import) means that one by the name, not Node's.
  let ownGlobal = false;
  const declares = (n: ts.Node) => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) || ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isImportSpecifier(n) || ts.isImportClause(n) || ts.isNamespaceImport(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === "global") ownGlobal = true;
    ts.forEachChild(n, declares);
  };
  declares(source);
  const isGlobal = (n: ts.Node) => isIdent(n, "globalThis") || (!ownGlobal && isIdent(n, "global"));
  const rootGlobal = (n: ts.Expression): boolean => {
    let at = unwrap(n);
    while (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at)) at = unwrap(at.expression);
    return isGlobal(at);
  };
  const visit = (node: ts.Node) => {
    if (found !== null) return;
    // Types say nothing of process state: `globalThis.PointerEvent`, `x as globalThis.Required<…>`.
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    // The registry's own binding: `const slots = globalThis as …`.
    if (ts.isVariableDeclaration(node) && registrySlots !== null && isIdent(node.name, registrySlots) && node.initializer && isIdent(unwrap(node.initializer), "globalThis")) return;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && rootGlobal(node.left)) {
      found = `process state outside the registry: ${short(source, node)}`;
      return;
    }
    if ((ts.isDeleteExpression(node) && rootGlobal(node.expression)) || ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && rootGlobal(node.operand))) {
      found = `process state outside the registry: ${short(source, node)}`;
      return;
    }
    // A property read off globalThis is no binding of it; a name is no use (`o.global`, `{ global: … }`, `interface { global }`).
    if (ts.isPropertyAccessExpression(node)) {
      if (isGlobal(unwrap(node.expression))) return;
      visit(node.expression);
      return;
    }
    if (ts.isElementAccessExpression(node) && isGlobal(unwrap(node.expression))) {
      visit(node.argumentExpression);
      return;
    }
    if (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node) || ts.isMethodDeclaration(node) || ts.isPropertySignature(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
      if (ts.isPropertyAssignment(node)) visit(node.initializer);
      else if (ts.isPropertyDeclaration(node) && node.initializer) visit(node.initializer);
      else if ((ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) && node.body) visit(node.body);
      return;
    }
    if (isGlobal(node)) {
      found = isIdent(node, "global") ? `process state through Node's global alias: ${short(source, node)}` : `globalThis bound outside a registry: ${short(source, node)}`;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * Why a reset call doesn't run on every path that answers success, or null when it does: see the
 * module's comment. `handler`: its function is a route handler (`GET`, `POST`, …), which may
 * answer an error first.
 */
export function resetCallSite(source: ts.SourceFile, call: ts.Node): string | null {
  const path = ancestorsOf(source, call);
  if (path.length === 0) return "a call Peeps can't place";
  const fnIndex = path.findIndex((n) => isFunctionLike(n));
  if (fnIndex < 0) return "a call outside a function";
  if (path.slice(fnIndex + 1).some((n) => isFunctionLike(n))) return "inside a closure or a callback";
  const fn = path[fnIndex] as ts.FunctionLikeDeclaration;
  // A module-level function: a declaration at the top, or `const f = () => …` at the top.
  const outer = path.slice(0, fnIndex);
  const topLevel = outer.every((n) => ts.isSourceFile(n) || ts.isVariableStatement(n) || ts.isVariableDeclarationList(n) || ts.isVariableDeclaration(n) || ts.isExportAssignment(n));
  if (!topLevel) return "in a function that isn't module-level";
  const name = ts.isFunctionDeclaration(fn) && fn.name ? fn.name.text : (outer.reverse().find((n) => ts.isVariableDeclaration(n)) as ts.VariableDeclaration | undefined)?.name.getText(source);
  const handler = name !== undefined && ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(name);
  const body = fn.body;
  if (!body || !ts.isBlock(body)) return "in a function whose body isn't a block";
  const inside = path.slice(fnIndex + 1);
  if (inside[0] !== body) return "a call Peeps can't place";
  const statement = inside[1];
  if (!statement || !(ts.isExpressionStatement(statement) || ts.isVariableStatement(statement) || ts.isReturnStatement(statement))) return `on a condition: ${statement ? short(source, statement) : "?"}`;
  for (const n of [...inside.slice(2), call]) {
    // An optional chain anywhere on the path (`logger?.info(reset())`, `a?.b.c(reset())`, `(a?.b)(reset())`) short-circuits the whole call (review Fable final B3).
    const ok =
      ts.isAwaitExpression(n) || ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isVariableDeclarationList(n) || ts.isVariableDeclaration(n) ||
      ts.isObjectLiteralExpression(n) || ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isArrayLiteralExpression(n) || ts.isSpreadElement(n) || ts.isNewExpression(n) ||
      (ts.isCallExpression(n) && !n.questionDotToken && !(n.flags & ts.NodeFlags.OptionalChain) && !optionalChainIn(n.expression));
    if (!ok) return `on a condition: ${short(source, n)}`;
  }
  // Nothing before it answers or throws, but a handler's error answer.
  for (const before of body.statements) {
    if (before === statement) break;
    let leaves = false;
    const visit = (n: ts.Node) => {
      if (ts.isReturnStatement(n) || ts.isThrowStatement(n)) leaves = true;
      if (!isFunctionLike(n)) ts.forEachChild(n, visit);
    };
    visit(before);
    if (!leaves) continue;
    if (handler && errorGuard(before)) continue;
    return `a path that answers before it: ${short(source, before)}`;
  }
  return null;
}

/** Whether an optional chain sits anywhere under a call's callee: nullish, the call never runs. */
function optionalChainIn(callee: ts.Expression): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (n.flags & ts.NodeFlags.OptionalChain) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(callee);
  return found;
}

/** `if (…) return <error answer>;` or `if (…) throw …;`, with no else. */
function errorGuard(statement: ts.Statement): boolean {
  if (!ts.isIfStatement(statement) || statement.elseStatement) return false;
  const then = ts.isBlock(statement.thenStatement) && statement.thenStatement.statements.length === 1 ? statement.thenStatement.statements[0]! : statement.thenStatement;
  if (ts.isThrowStatement(then)) return true;
  if (!ts.isReturnStatement(then) || !then.expression) return false;
  let answer = unwrap(then.expression);
  if (ts.isAwaitExpression(answer)) answer = unwrap(answer.expression);
  // `Response.json(body, init)`, `NextResponse.json(body, init)`, `new Response(body, init)`, `new NextResponse(body, init)`.
  const args = ts.isCallExpression(answer) && ts.isPropertyAccessExpression(answer.expression) && answer.expression.name.text === "json" ? answer.arguments : ts.isNewExpression(answer) && ts.isIdentifier(answer.expression) && ["Response", "NextResponse"].includes(answer.expression.text) ? answer.arguments : undefined;
  const init = args?.[1] && unwrap(args[1]);
  if (!init || !ts.isObjectLiteralExpression(init)) return false;
  return init.properties.some((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "status" && ts.isNumericLiteral(unwrap(p.initializer)) && Number((unwrap(p.initializer) as ts.NumericLiteral).text) >= 400);
}
