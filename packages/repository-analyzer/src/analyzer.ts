import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

export interface SourceLocation {
  file: string;
  lineStart: number;
  lineEnd: number;
}

export interface ExtractedFunction {
  name: string;
  file: string;
  lineStart: number;
  lineEnd: number;
  isExported: boolean;
  isAsync: boolean;
  calls: string[];
}

export interface ExtractedClass {
  name: string;
  file: string;
  lineStart: number;
  lineEnd: number;
  methods: string[];
  isExported: boolean;
}

export interface ExtractedRoute {
  method: string;
  path: string;
  handler: string;
  file: string;
  line: number;
}

export interface ModuleDependencyEdge {
  sourceFile: string;
  targetSpecifier: string;
  resolvedFile?: string;
  isExternal: boolean;
}

export interface FileAnalysis {
  file: string;
  imports: Array<{ specifier: string; bindings: string[] }>;
  exports: string[];
  functions: ExtractedFunction[];
  classes: ExtractedClass[];
  routes: ExtractedRoute[];
}

export interface RepositoryAnalysisOutput {
  rootPath: string;
  analyzedAt: string;
  fileCount: number;
  files: FileAnalysis[];
  dependencies: ModuleDependencyEdge[];
  routes: ExtractedRoute[];
  callGraph: Array<{ caller: string; callee: string; file: string; line: number }>;
  summary: {
    totalFunctions: number;
    totalClasses: number;
    totalRoutes: number;
    externalPackages: string[];
  };
}

const IGNORED_DIRS = new Set(["node_modules", "dist", "build", ".git", "coverage"]);
const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "use"]);

async function collectTypeScriptFiles(rootDir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(current: string) {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (/\.(ts|tsx|mts|cts)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        results.push(fullPath);
      }
    }
  }

  await walk(rootDir);
  return results.sort();
}

function getLineSpan(sourceFile: ts.SourceFile, node: ts.Node): { lineStart: number; lineEnd: number } {
  const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
  return { lineStart: start.line + 1, lineEnd: end.line + 1 };
}

function hasExportModifier(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function hasAsyncModifier(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));
}

function resolveRelativeImport(
  fromRelFile: string,
  specifier: string,
  knownFiles: Set<string>
): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const fromDir = path.posix.dirname(fromRelFile);
  const rawJoined = path.posix.normalize(path.posix.join(fromDir, specifier));
  const candidates = [
    rawJoined,
    rawJoined.replace(/\.js$/, ".ts"),
    rawJoined.replace(/\.js$/, ".tsx"),
    `${rawJoined}.ts`,
    `${rawJoined}.tsx`,
    path.posix.join(rawJoined, "index.ts"),
  ];
  return candidates.find((c) => knownFiles.has(c));
}

export function analyzeSourceText(
  relativeFilePath: string,
  content: string
): {
  analysis: FileAnalysis;
  callEdges: Array<{ caller: string; callee: string; file: string; line: number }>;
} {
  const sourceFile = ts.createSourceFile(
    relativeFilePath,
    content,
    ts.ScriptTarget.ES2022,
    true,
    relativeFilePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const imports: FileAnalysis["imports"] = [];
  const exports: string[] = [];
  const functions: ExtractedFunction[] = [];
  const classes: ExtractedClass[] = [];
  const routes: ExtractedRoute[] = [];
  const callEdges: Array<{ caller: string; callee: string; file: string; line: number }> = [];

  function collectCalls(node: ts.Node, callerName: string, callSet: Set<string>) {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      const calleeName = expr.getText(sourceFile);
      callSet.add(calleeName);
      const { lineStart } = getLineSpan(sourceFile, node);
      callEdges.push({
        caller: callerName,
        callee: calleeName,
        file: relativeFilePath,
        line: lineStart,
      });

      // Detect Express-style route registrations: app.get('/path', handler) or router.post('/path', ...)
      if (ts.isPropertyAccessExpression(expr)) {
        const methodName = expr.name.text.toLowerCase();
        if (HTTP_METHODS.has(methodName) && node.arguments.length >= 2) {
          const firstArg = node.arguments[0];
          const secondArg = node.arguments[node.arguments.length - 1];
          if (firstArg && ts.isStringLiteralLike(firstArg)) {
            routes.push({
              method: methodName.toUpperCase(),
              path: firstArg.text,
              handler: secondArg ? secondArg.getText(sourceFile).slice(0, 80) : "anonymous",
              file: relativeFilePath,
              line: lineStart,
            });
          }
        }
      }
    }
    ts.forEachChild(node, (child) => collectCalls(child, callerName, callSet));
  }

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const bindings: string[] = [];
      const clause = node.importClause;
      if (clause?.name) bindings.push(clause.name.text);
      if (clause?.namedBindings) {
        if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            bindings.push(el.name.text);
          }
        } else if (ts.isNamespaceImport(clause.namedBindings)) {
          bindings.push(`* as ${clause.namedBindings.name.text}`);
        }
      }
      imports.push({ specifier: node.moduleSpecifier.text, bindings });
    } else if (ts.isExportDeclaration(node)) {
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          exports.push(el.name.text);
        }
      }
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text;
      const isExported = hasExportModifier(node);
      if (isExported) exports.push(name);
      const span = getLineSpan(sourceFile, node);
      const calls = new Set<string>();
      if (node.body) collectCalls(node.body, name, calls);
      functions.push({
        name,
        file: relativeFilePath,
        ...span,
        isExported,
        isAsync: hasAsyncModifier(node),
        calls: Array.from(calls),
      });
    } else if (ts.isVariableStatement(node)) {
      const isExported = hasExportModifier(node);
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          const varName = decl.name.text;
          if (isExported) exports.push(varName);
          if (
            decl.initializer &&
            (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
          ) {
            const span = getLineSpan(sourceFile, decl.initializer);
            const calls = new Set<string>();
            collectCalls(decl.initializer.body, varName, calls);
            functions.push({
              name: varName,
              file: relativeFilePath,
              ...span,
              isExported,
              isAsync: hasAsyncModifier(decl.initializer),
              calls: Array.from(calls),
            });
          }
        }
      }
    } else if (ts.isClassDeclaration(node) && node.name) {
      const className = node.name.text;
      const isExported = hasExportModifier(node);
      if (isExported) exports.push(className);
      const methods: string[] = [];
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member) && member.name) {
          const methodName = member.name.getText(sourceFile);
          methods.push(methodName);
          if (member.body) {
            const calls = new Set<string>();
            collectCalls(member.body, `${className}.${methodName}`, calls);
          }
        }
      }
      const span = getLineSpan(sourceFile, node);
      classes.push({
        name: className,
        file: relativeFilePath,
        ...span,
        methods,
        isExported,
      });
    } else if (ts.isCallExpression(node)) {
      // Top-level route registrations outside named functions
      const expr = node.expression;
      if (ts.isPropertyAccessExpression(expr)) {
        const methodName = expr.name.text.toLowerCase();
        if (HTTP_METHODS.has(methodName) && node.arguments.length >= 2) {
          const firstArg = node.arguments[0];
          const lastArg = node.arguments[node.arguments.length - 1];
          if (firstArg && ts.isStringLiteralLike(firstArg)) {
            const { lineStart } = getLineSpan(sourceFile, node);
            routes.push({
              method: methodName.toUpperCase(),
              path: firstArg.text,
              handler: lastArg ? lastArg.getText(sourceFile).slice(0, 80) : "anonymous",
              file: relativeFilePath,
              line: lineStart,
            });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  // Deduplicate routes collected from both top-level and function bodies
  const uniqueRoutes = new Map<string, ExtractedRoute>();
  for (const r of routes) {
    uniqueRoutes.set(`${r.method}:${r.path}:${r.line}`, r);
  }

  return {
    analysis: {
      file: relativeFilePath,
      imports,
      exports: Array.from(new Set(exports)),
      functions,
      classes,
      routes: Array.from(uniqueRoutes.values()),
    },
    callEdges,
  };
}

export async function analyzeRepositoryDirectory(
  rootPath: string
): Promise<RepositoryAnalysisOutput> {
  const absRoot = path.resolve(rootPath);
  const absFiles = await collectTypeScriptFiles(absRoot);
  const relFiles = absFiles.map((f) => path.relative(absRoot, f).replace(/\\/g, "/"));
  const knownFiles = new Set(relFiles);

  const fileAnalyses: FileAnalysis[] = [];
  const callGraph: RepositoryAnalysisOutput["callGraph"] = [];
  const dependencies: ModuleDependencyEdge[] = [];
  const externalSet = new Set<string>();
  const allRoutes: ExtractedRoute[] = [];

  for (let i = 0; i < absFiles.length; i++) {
    const absFile = absFiles[i]!;
    const relFile = relFiles[i]!;
    const content = await fs.readFile(absFile, "utf8");
    const { analysis, callEdges } = analyzeSourceText(relFile, content);
    fileAnalyses.push(analysis);
    callGraph.push(...callEdges);
    allRoutes.push(...analysis.routes);

    for (const imp of analysis.imports) {
      const isExternal = !imp.specifier.startsWith(".");
      if (isExternal) {
        externalSet.add(imp.specifier);
      }
      dependencies.push({
        sourceFile: relFile,
        targetSpecifier: imp.specifier,
        resolvedFile: isExternal
          ? undefined
          : resolveRelativeImport(relFile, imp.specifier, knownFiles),
        isExternal,
      });
    }
  }

  return {
    rootPath: absRoot,
    analyzedAt: new Date().toISOString(),
    fileCount: fileAnalyses.length,
    files: fileAnalyses,
    dependencies,
    routes: allRoutes,
    callGraph,
    summary: {
      totalFunctions: fileAnalyses.reduce((acc, f) => acc + f.functions.length, 0),
      totalClasses: fileAnalyses.reduce((acc, f) => acc + f.classes.length, 0),
      totalRoutes: allRoutes.length,
      externalPackages: Array.from(externalSet).sort(),
    },
  };
}
