import { HEALTH_PATH } from '@fasttrack/shared';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const apiUrl = process.env.API_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  test: { include: ['src/**/*.test.{ts,tsx}', 'worker/**/*.test.ts'] },
  server: {
    port: 5180,
    strictPort: true,
    proxy: {
      '/api': { target: apiUrl, rewrite: (path) => path.replace(/^\/api/, '') },
      [HEALTH_PATH]: apiUrl,
    },
  },
});
