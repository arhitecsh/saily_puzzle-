import { defineConfig } from 'vitest/config';

export default defineConfig({
  server:{proxy:{'/api':`http://127.0.0.1:${process.env.API_PORT??5174}`}},
  test: { include: ['tests/**/*.test.ts'], testTimeout: 15000 },
  build: { target: 'es2022' },
});
