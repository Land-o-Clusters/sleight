// I6 (gi1f): `let app = await cua.openFile("/path", "TextEdit")` as a cell's first statement opens the file through
// open_file's own route (argument checks, approval, lease, native open and the read that confirms the document's
// window), then runs the rest of the cell on that confirmed handle. GTF1 Fable F: textedit-edit spent one model turn
// between open_file and its edit. The worker has no openFile: only the relay's split can run one.
import { parseCell, walk, literalValue } from './code-ast.mjs';

export const OPEN_FILE_FIX = /* notice */ 'cua.openFile: use `let app = await cua.openFile("/path", "App")` with literal strings as the first statement. Nothing ran.';

// Every reference to cua.openFile, called or not, so an alias can't reach the worker.
const references = ast => [...walk(ast)].filter(node => node.type === 'MemberExpression' &&
  node.object.type === 'Identifier' && node.object.name === 'cua' &&
  (node.computed ? literalValue(node.property) === 'openFile' : node.property.name === 'openFile'));

// Returns undefined when the cell has no cua.openFile, { fix } when it has one this can't run, else the open_file
// arguments, the handle's name and bind(handle): the cell with its first statement bound to the opened handle.
export function planOpenFile(code, ast) {
  if (typeof code !== 'string' || !code.includes('openFile') || !ast) return;
  const found = references(ast);
  if (!found.length) return;
  const statement = ast.body?.[0];
  const declarator = statement?.type === 'VariableDeclaration' && ['let', 'const', 'var'].includes(statement.kind) &&
    statement.declarations.length === 1 ? statement.declarations[0] : undefined;
  const call = declarator?.init?.type === 'AwaitExpression' ? declarator.init.argument : undefined;
  const path = literalValue(call?.arguments?.[0]), app = literalValue(call?.arguments?.[1]);
  if (found.length !== 1 || declarator?.id?.type !== 'Identifier' || call?.type !== 'CallExpression' || call.optional ||
      call.callee !== found[0] || found[0].optional || call.arguments.length !== 2 ||
      typeof path !== 'string' || !path.trim() || typeof app !== 'string' || !app.trim()) return { fix: OPEN_FILE_FIX };
  const name = declarator.id.name, [start, end] = statement.range;
  return { open: { app, path }, name,
    bind: handle => code.slice(0, start) + `${statement.kind} ${name} = ${handle};` + code.slice(end) };
}

export function openFileAcquisition(code) {
  if (typeof code !== 'string' || !code.includes('openFile')) return;
  const parsed = parseCell(code);
  if (parsed.error) return; // The runtime reports the syntax error.
  return planOpenFile(code, parsed.ast);
}
