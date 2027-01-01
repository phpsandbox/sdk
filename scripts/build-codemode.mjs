import { writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { build } from 'esbuild';
import ts from 'typescript';

// Worker Loader modules must include their npm dependencies.
const bundle = await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  write: false,
});

// Index the declarations reachable from the compiled entry point, including types returned by SDK methods.
const program = ts.createProgram(['dist/index.d.ts'], { module: ts.ModuleKind.NodeNext, types: [], strict: true });
const checker = program.getTypeChecker();
const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
const declarations = new Map();
const dist = resolve('dist') + sep;
for (const source of program.getSourceFiles()) {
  if (!resolve(source.fileName).startsWith(dist)) {
    continue;
  }
  for (const statement of source.statements) {
    if (
      !(
        ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isFunctionDeclaration(statement)
      ) ||
      !statement.name
    ) {
      continue;
    }
    const name = statement.name.text;
    let declaration = statement;
    if (ts.isClassDeclaration(statement)) {
      const publicMembers = statement.members.filter(
        (member) =>
          !(ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) &&
          !(member.name && ts.isPrivateIdentifier(member.name))
      );
      declaration = ts.factory.updateClassDeclaration(
        statement,
        statement.modifiers,
        statement.name,
        statement.typeParameters,
        statement.heritageClauses,
        publicMembers
      );
    }
    let text = printer.printNode(ts.EmitHint.Unspecified, declaration, source);
    if (
      ts.isTypeAliasDeclaration(statement) &&
      ts.isTypeReferenceNode(statement.type) &&
      statement.type.typeName.getText(source) === 'z.infer'
    ) {
      const shape = checker.typeToString(
        checker.getTypeAtLocation(statement),
        statement,
        ts.TypeFormatFlags.InTypeAlias | ts.TypeFormatFlags.NoTruncation
      );
      text = `type ${name} = ${shape};`;
    }
    const previous = declarations.get(name);
    declarations.set(name, previous ? previous + '\n' + text : text);
  }
}
await writeFile(
  'dist/codemode/assets.js',
  [
    'export const sdkSource = ' + JSON.stringify(bundle.outputFiles[0].text) + ';',
    'export const sdkTypes = ' + JSON.stringify(Object.fromEntries(declarations)) + ';',
    '',
  ].join('\n')
);
