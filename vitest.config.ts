import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // The integration tests open real sockets and spawn the CLI. On a healthy
    // machine the whole suite takes about two seconds; the wide limit only
    // keeps a stalled CI box from turning a slow socket close into a failure.
    testTimeout: 30_000,
  },
})
