#!/usr/bin/env node
import { runInit } from './commands/init.js';
import { runRefresh } from './commands/refresh.js';
import { runStatus } from './commands/status.js';

// Exit codes: 0 clean, 1 Drift or Ripple, 2 any Broken/Missing (report
// codes); 3 reserved for tool failure, so report semantics stay unpolluted.
const EXIT_FAILURE = 3;

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'init':
      if (rest.length > 0) {
        throw new Error(`unexpected argument "${rest[0]}" — init takes no flags`);
      }
      return runInit(process.cwd());
    case 'status':
      return runStatus(process.cwd(), rest);
    case 'refresh':
      return runRefresh(process.cwd(), rest);
    default:
      console.error(
        'usage: code2doc <init> | code2doc status [--json] [--fail-on <classes>] [--baseline <cache>] [--update-baseline] [--require-baseline] | code2doc refresh [--json]',
      );
      return EXIT_FAILURE;
  }
}

// exitCode (never process.exit): piped stdout on macOS writes
// asynchronously, and process.exit would truncate large reports at the
// 64KiB kernel pipe buffer before libuv flushes them.
main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = EXIT_FAILURE;
  });
