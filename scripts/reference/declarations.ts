// Overhaul §10.3. Read private registry declarations with the project
// compiler, without evaluating source text or starting a server.
import { join } from "node:path";
import { API } from "typescript/unstable/async";
import * as ts from "typescript/unstable/ast";
import { ROOT } from "./markdown";

export async function declarations(file: string) {
  const api = new API({ cwd: ROOT });
  const project = join(ROOT, "tsconfig.json");
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [project] });
    try {
      const source = await snapshot.getProject(project)?.program.getSourceFile(join(ROOT, file));
      if (!source) throw new Error("Missing TypeScript source " + file);
      const values = new Map<string, ts.Expression>();
      for (const statement of source.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const d of statement.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.initializer) values.set(d.name.text, d.initializer);
        }
      }
      return {
        text: (node: ts.Node) => node.getText(source),
        get(name: string) {
          const node = values.get(name);
          if (!node) throw new Error(file + " has no declaration for " + name);
          return node;
        },
      };
    } finally {
      await snapshot.dispose();
    }
  } finally {
    await api.close();
  }
}

export function fields(node: ts.Expression) {
  if (!ts.isObjectLiteralExpression(node)) throw new Error("Expected an object literal");
  return node.properties.map(property => {
    if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
      throw new Error("Expected a named property in the registry");
    }
    return [property.name.text, property.initializer] as const;
  });
}
