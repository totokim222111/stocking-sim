import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: { port: 5178, strictPort: false },
  preview: { port: 5178, strictPort: false },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
