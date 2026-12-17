// TypeScript 7 is a native binary without an in-process compiler API, so the
// browser bundle uses the last JavaScript compiler (6.x) via an npm alias.
import ts from "typescript-js";
import type { Diagnostic } from "./index.js";

// Isolated transpilation is syntax validation, not a language service.
export function compile(source: string) {
  if (source.length > 262144)
    throw new RangeError("Studio source exceeds 256 Ki characters");
  const output = ts.transpileModule(source, {
    fileName: "scene.ts",
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      isolatedModules: true,
    },
  });
  const diagnostics: Diagnostic[] = [];
  for (const d of output.diagnostics ?? []) {
    if (d.category !== ts.DiagnosticCategory.Error) continue;
    const pos =
      d.file && d.start !== undefined
        ? d.file.getLineAndCharacterOfPosition(d.start)
        : undefined;
    diagnostics.push({
      message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
      line: pos && pos.line + 1,
      column: pos && pos.character + 1,
    });
  }
  return { code: output.outputText, diagnostics };
}
