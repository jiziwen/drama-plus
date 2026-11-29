import { runCli } from './cli.mjs';
process.exitCode = runCli('audit', process.argv.slice(2));
