// Closed group/task entry point. Only the host constructs these arguments.
import { parseArgs, runBank } from '../release-ab/v200/queue.mjs';
const args = process.argv.slice(2), selection = {};
for (const [flag, key] of [['--group', 'smokeGroup'], ['--target', 'smokeTarget'], ['--rounds', 'smokeRounds']]) {
  const index = args.indexOf(flag);
  if (index >= 0) { selection[key] = args[index + 1]; args.splice(index, 2); }
}
if (selection.smokeRounds !== undefined) selection.smokeRounds = Number(selection.smokeRounds);
process.exitCode = await runBank({ ...parseArgs(args, true), ...selection });
