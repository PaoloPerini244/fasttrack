import { HEALTH_PATH } from '@fasttrack/shared';
import { defineConfig, devices } from '@playwright/test';

// Levanta su propia API y web contra el Postgres local del CI (TEST_DATABASE_URL), nunca contra Neon.
const databaseUrl = process.env.TEST_DATABASE_URL ?? '';
const workers = Number(process.env.E2E_WORKERS ?? 1);

export default defineConfig({
  testDir: './e2e',
  retries: 1,
  workers,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? 'github' : 'list',
  // Animaciones apagadas: los popups de antd quedan quietos y en su lugar.
  use: { baseURL: 'http://localhost:5180', trace: 'retain-on-failure', reducedMotion: 'reduce' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm --filter @fasttrack/api start',
      url: `http://localhost:3000${HEALTH_PATH}`,
      env: {
        NODE_ENV: 'test',
        PORT: '3000',
        LOG_LEVEL: 'warn',
        DATABASE_URL: databaseUrl,
        // «Probá el bot» con el bot falso (sin clave de la IA).
        BOT_FAKE_LLM: 'true',
      },
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'pnpm --filter @fasttrack/web dev',
      url: 'http://localhost:5180',
      reuseExistingServer: !process.env.CI,
    },
  ],
});
