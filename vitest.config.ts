import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: ['tests/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    fileParallelism: false,
    // Whatever the shell has set, no test can reach the app's own database. Theirs is TEST_DATABASE_URL.
    env: { DATABASE_URL: '' },
  },
})
