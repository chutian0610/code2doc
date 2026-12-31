import { defineConfig } from 'vitest/config';

// Mutation testing uses only tests that import src in-process. The CLI
// integration suite exercises dist/cli.js in a child process, so it cannot
// attribute coverage to instrumented src and would turn the report into noise.
export default defineConfig({
  test: {
    include: [
      'test/anchors.test.ts',
      'test/links.test.ts',
      'test/manifest.test.ts',
      'test/commands/**/*.test.ts',
      'test/cli/gate-property.test.ts',
      'test/extractor/**/*.test.ts',
    ],
  },
});
