import { defineConfig } from 'vitest/config';

// Plain Node tests: the brain's SQLite is node:sqlite behind the same small interface
// the Durable Object uses, and Google is a fake server (test/fake-google.ts).
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
