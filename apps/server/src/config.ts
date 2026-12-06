import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const ConfigSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().default('postgres://chat:chat@localhost:5432/chat'),
  FILES_DIR: z.string().default('./data/files'),
  PUBLIC_DIR: z.string().default(fileURLToPath(new URL('../public', import.meta.url))),
  SMTP_URL: z.string().default('smtp://localhost:1025'),
  MAIL_FROM: z.string().default('Chat <no-reply@chat.local>'),
  /** Where the browser opens the app; e-mailed links start with it (never the request's Host). */
  APP_URL: z
    .string()
    .url()
    .default('http://localhost:3000')
    .transform((s) => s.replace(/\/+$/, '')),
  COOKIE_SECURE: bool.default('false'),
  SEED_DEMO_USERS: bool.default('true'),
  /**
   * Extra browser origins allowed to open the WebSocket and upload files, comma-separated
   * (e.g. "https://chat.example.com"). Same-host origins are always allowed.
   */
  WS_ALLOWED_ORIGINS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return ConfigSchema.parse(env);
}
