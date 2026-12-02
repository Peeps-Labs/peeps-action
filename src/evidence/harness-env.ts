/** Environment names in a source, by its syntax (PQA-3201 A2). The scanner's process only: the parser stays out of the action's. */
import ts from "typescript";

/**
 * The environment names a source references, read from its syntax (review sol P1-4): `process.env.X`,
 * `process.env?.X`, `process.env["X"]`, `const { X } = process.env`, and `env.X` with `env` from
 * `node:process`. Comments, strings and `obj.process.env` name nothing. A read of the environment
 * whole or by a computed name (`parse(process.env)`, `{ ...process.env }`, a rest element,
 * `process.env[k]`) can't name a set: `dynamic`, which makes the environment component
 * unreadable rather than narrowed (review opus #4).
 */
export function envNamesIn(text: string, file = "source.tsx"): { names: string[]; dynamic: boolean } {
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
        else dynamic = true;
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

