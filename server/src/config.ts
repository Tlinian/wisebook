import { z } from 'zod';

export const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_PATH: z.string().default('./data/wisebook.db'),
  TOKEN_ENCRYPTION_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/,
    'TOKEN_ENCRYPTION_KEY must contain 32 random bytes encoded as 64 hex characters'),
  EZBOOKKEEPING_URL: z.url().default('http://127.0.0.1:8080'),
  XHS_APP_ID: z.string().trim().default(''),
  XHS_APP_SECRET: z.string().trim().default(''),
  DEV_LOGIN_SECRET: z.string().default(''),
  FEEDBACK_ADMIN_TOKEN: z.string().regex(/^(?:[a-zA-Z0-9_-]{32,128})?$/).default(''),
}).superRefine((value, ctx) => {
  if (!!value.XHS_APP_ID !== !!value.XHS_APP_SECRET) {
    ctx.addIssue({ code: 'custom', message: 'Configure XHS_APP_ID and XHS_APP_SECRET together' });
  }
  if (value.NODE_ENV === 'production' && value.DEV_LOGIN_SECRET) {
    ctx.addIssue({ code: 'custom', message: 'Production must disable DEV_LOGIN_SECRET' });
  }
  if (value.NODE_ENV === 'production' && (!value.XHS_APP_ID || !value.XHS_APP_SECRET)) {
    ctx.addIssue({ code: 'custom', message: 'Production requires XHS_APP_ID and XHS_APP_SECRET' });
  }
  if (value.DEV_LOGIN_SECRET && value.DEV_LOGIN_SECRET.length < 32) {
    ctx.addIssue({ code: 'custom', message: 'DEV_LOGIN_SECRET must have at least 32 characters' });
  }
});
export type Config = z.infer<typeof configSchema>;
export function readConfig(): Config { return configSchema.parse(process.env); }
