import { runCli } from './cli.mjs';
process.exitCode = runCli('duration', process.argv.slice(2));
