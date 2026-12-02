/** Environment names in a source, by its syntax (PQA-3201 A2). The scanner's process only: the parser stays out of the action's. */
import ts from "typescript";

/**
 * The environment names a source references, read from its syntax (review sol P1-4): `process.env.X`,
 * `process.env?.X`, `process.env["X"]`, `const { X } = process.env`, and `env.X` with `env` from
 * `node:process`. Comments, strings and `obj.process.env` name nothing. A read of the environment
 * whole or by a computed name (`parse(process.env)`, `{ ...process.env }`, a rest element,
 * `process.env[k]`) can't name a set: `dynamic`, logged by the job, contributing nothing
 * (BUILD-PLAN §2.1 and §10). An index read over a constant list of names (`NAMES.filter((n) =>
 * process.env[n])`, `for (const n of NAMES)`, `process.env[KEY]` with a `const` string) names
 * that list.
 */
export function envNamesIn(text: string, file = "source.tsx", imported?: ImportedList): { names: string[]; dynamic: boolean } {
  let source: ts.SourceFile;
  try {
    source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  } catch {
    return { names: [], dynamic: true };
  }
  const names = new Set<string>();
  let dynamic = false;
  // Identifiers that are the environment object: `env` imported from `process`/`node:process`.
  const envNames = new Set<string>();
  const processNames = new Set(["process"]);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== "process" && statement.moduleSpecifier.text !== "node:process") continue;
    const clause = statement.importClause;
    if (clause?.name) processNames.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) processNames.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) if ((el.propertyName ?? el.name).text === "env") envNames.add(el.name.text);
  }
  const unwrap = (n: ts.Node): ts.Node => (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n) ? unwrap(n.expression) : n);
  const isEnv = (n: ts.Node): boolean => {
    const e = unwrap(n);
    if (ts.isIdentifier(e)) return envNames.has(e.text);
    return ts.isPropertyAccessExpression(e) && e.name.text === "env" && ts.isIdentifier(unwrap(e.expression)) && processNames.has((unwrap(e.expression) as ts.Identifier).text);
  };
  const visit = (node: ts.Node): void => {
    if (isEnv(node)) {
      const parent = node.parent;
      if ((ts.isPropertyAccessExpression(parent)) && parent.expression === node) names.add(parent.name.text);
      else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
        if (ts.isStringLiteralLike(parent.argumentExpression)) names.add(parent.argumentExpression.text);
        else {
          const listed = constantNames(source, parent.argumentExpression, imported);
          if (listed) for (const name of listed) names.add(name);
          else dynamic = true;
        }
      } else if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isObjectBindingPattern(parent.name)) {
        for (const el of parent.name.elements) {
          if (el.dotDotDotToken) dynamic = true;
          else {
            const key = el.propertyName ?? el.name;
            if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) names.add(key.text);
            else dynamic = true;
          }
        }
      } else if (!(ts.isIdentifier(node) && isNameOnly(node))) dynamic = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { names: [...names].sort(), dynamic };
}

/** An identifier that names, rather than reads: an import binding, a declaration, a property name. */
function isNameOnly(node: ts.Identifier): boolean {
  const p = node.parent;
  return ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p) || (ts.isPropertyAccessExpression(p) && p.name === node) || (ts.isPropertyAssignment(p) && p.name === node) || (ts.isVariableDeclaration(p) && p.name === node) || ts.isParameter(p) || ts.isBindingElement(p);
}


/** Array methods that read a list without changing it; their callback's first parameter is an element. */
const ELEMENT_CALLBACK = new Set(["filter", "map", "some", "every", "forEach", "find", "findIndex", "flatMap"]);
const READ_ONLY = new Set([...ELEMENT_CALLBACK, "includes", "indexOf", "join", "slice", "at"]);

/**
 * The names an index expression can only be, when they are a constant list: a `const` string,
 * an element of a `const` array of string literals that is never changed, through a callback
 * of a read-only array method or a `for…of`, never reassigned. Anything else: null.
 */
function constantNames(source: ts.SourceFile, expr: ts.Expression, imported?: ImportedList): string[] | null {
  const e = unwrapExpr(expr);
  if (ts.isStringLiteralLike(e)) return [e.text];
  if (!ts.isIdentifier(e)) return null;
  const name = e.text;
  for (let node: ts.Node = e; node.parent; node = node.parent) {
    const at = node.parent;
    if (ts.isFunctionLike(at) && at.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === name)) {
      const first = at.parameters[0];
      if (!first || !ts.isIdentifier(first.name) || first.name.text !== name || assigned(at, name)) return null;
      const call = at.parent;
      if (!(ts.isArrowFunction(at) || ts.isFunctionExpression(at)) || !ts.isCallExpression(call) || call.arguments[0] !== at) return null;
      const callee = call.expression;
      if (!ts.isPropertyAccessExpression(callee) || !ELEMENT_CALLBACK.has(callee.name.text)) return null;
      return constantList(source, callee.expression, imported);
    }
    if (ts.isForOfStatement(at) && ts.isVariableDeclarationList(at.initializer) && at.initializer.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name)) {
      if (!(at.initializer.flags & ts.NodeFlags.Const) && assigned(at.statement, name)) return null;
      return constantList(source, at.expression, imported);
    }
  }
  const declared = declarationsOf(source, name);
  if (declared.length !== 1 || !declared[0]!.initializer) return null;
  const init = unwrapExpr(declared[0]!.initializer);
  return isConst(declared[0]!) && ts.isStringLiteralLike(init) ? [init.text] : null;
}

/** The constant list another module exports under a name, by the specifier this one imports it from; null when it isn't one. */
export type ImportedList = (specifier: string, name: string) => string[] | null;

/** The names of `export const NAME = [...]` in a module, when that list is a constant one (see `constantList`). */
export function exportedConstantList(text: string, name: string, file = "source.ts"): string[] | null {
  let source: ts.SourceFile;
  try {
    source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  } catch {
    return null;
  }
  const declared = declarationsOf(source, name);
  const statement = declared[0]?.parent.parent;
  if (declared.length !== 1 || !statement || !ts.isVariableStatement(statement) || !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return null;
  return constantList(source, declared[0]!.name as ts.Identifier);
}

/**
 * A `const` array of string literals, declared once in the file (or imported from a module that
 * exports one) and only ever read here.
 */
function constantList(source: ts.SourceFile, expr: ts.Expression, imported?: ImportedList): string[] | null {
  const e = unwrapExpr(expr);
  if (ts.isArrayLiteralExpression(e)) return e.elements.every(ts.isStringLiteralLike) ? e.elements.map((el) => (el as ts.StringLiteralLike).text) : null;
  if (!ts.isIdentifier(e)) return null;
  const declared = declarationsOf(source, e.text);
  const specifiers = importsOf(source, e.text);
  let names: string[] | null = null;
  let own: ts.Node | undefined;
  if (declared.length === 1 && specifiers.length === 0) {
    own = declared[0]!.name;
    const init = declared[0]!.initializer ? unwrapExpr(declared[0]!.initializer) : undefined;
    if (!isConst(declared[0]!) || !init || !ts.isArrayLiteralExpression(init) || !init.elements.every(ts.isStringLiteralLike)) return null;
    names = init.elements.map((el) => (el as ts.StringLiteralLike).text);
  } else if (declared.length === 0 && specifiers.length === 1 && imported) {
    const [specifier, exported, local] = specifiers[0]!;
    own = local;
    names = imported(specifier, exported);
  }
  if (!names || !own) return null;
  let readOnly = true;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === e.text && node !== own) {
      const p = node.parent;
      const ok =
        (ts.isPropertyAccessExpression(p) && p.expression === node && READ_ONLY.has(p.name.text) && ts.isCallExpression(p.parent) && p.parent.expression === p) ||
        (ts.isForOfStatement(p) && p.expression === node) ||
        (ts.isPropertyAccessExpression(p) && p.name === node);
      if (!ok) readOnly = false;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return readOnly ? names : null;
}

/** Named imports binding `local`: [specifier, the exported name, the local binding]. */
function importsOf(source: ts.SourceFile, local: string): Array<[string, string, ts.Identifier]> {
  const out: Array<[string, string, ts.Identifier]> = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (statement.importClause?.name?.text === local) out.push([statement.moduleSpecifier.text, "default", statement.importClause.name]);
    if (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === local) out.push([statement.moduleSpecifier.text, "*", bindings.name]);
    if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) if (el.name.text === local) out.push([statement.moduleSpecifier.text, (el.propertyName ?? el.name).text, el.name]);
  }
  return out;
}

const unwrapExpr = (n: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) ? unwrapExpr(n.expression) : n);

function declarationsOf(source: ts.SourceFile, name: string): ts.VariableDeclaration[] {
  const out: ts.VariableDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const isConst = (d: ts.VariableDeclaration) => ts.isVariableDeclarationList(d.parent) && (d.parent.flags & ts.NodeFlags.Const) !== 0;

/** The identifier is assigned, or updated, anywhere within the node. */
function assigned(within: ts.Node, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isIdentifier(node.left) && node.left.text === name) found = true;
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && ts.isIdentifier(node.operand) && node.operand.text === name) found = true;
    ts.forEachChild(node, visit);
  };
  visit(within);
  return found;
}
