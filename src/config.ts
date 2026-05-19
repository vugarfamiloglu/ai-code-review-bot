import { config as loadEnv } from 'dotenv';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

loadEnv();

const envSchema = z.object({
  // Server
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  // GitHub
  GITHUB_APP_ID: z.coerce.number().int().positive(),
  GITHUB_APP_PRIVATE_KEY_PATH: z.string().default('./private-key.pem'),
  GITHUB_WEBHOOK_SECRET: z.string().min(1),

  // Anthropic
  ANTHROPIC_API_KEY: z.string().min(1),
  CLAUDE_MODEL: z.string().default('claude-sonnet-4-6'),
  CLAUDE_MAX_TOKENS: z.coerce.number().int().positive().default(4096),

  // DB
  DATABASE_PATH: z.string().default('./data/reviews.db'),

  // Behavior
  MAX_DIFF_SIZE_BYTES: z.coerce.number().int().positive().default(200_000),
  ENABLED_REPOS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean),
    ),
  REVIEW_DRAFT_PRS: z
    .string()
    .default('false')
    .transform((s) => s.toLowerCase() === 'true'),
  DEFAULT_REVIEW_LANGUAGE: z.enum(['en', 'az', 'ru', 'tr']).default('en'),
});

type Env = z.infer<typeof envSchema>;

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:\n', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const env: Env = parsed.data;

const privateKeyPath = resolve(env.GITHUB_APP_PRIVATE_KEY_PATH);
let privateKey: string;
try {
  privateKey = readFileSync(privateKeyPath, 'utf8');
} catch (err) {
  console.error(`Failed to read GitHub App private key at ${privateKeyPath}`);
  console.error('Place your downloaded .pem file there or set GITHUB_APP_PRIVATE_KEY_PATH.');
  throw err;
}

export const config = {
  server: {
    port: env.PORT,
    host: env.HOST,
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    isProd: env.NODE_ENV === 'production',
  },
  github: {
    appId: env.GITHUB_APP_ID,
    privateKey,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET,
  },
  anthropic: {
    apiKey: env.ANTHROPIC_API_KEY,
    model: env.CLAUDE_MODEL,
    maxTokens: env.CLAUDE_MAX_TOKENS,
  },
  db: {
    path: resolve(env.DATABASE_PATH),
  },
  behavior: {
    maxDiffSizeBytes: env.MAX_DIFF_SIZE_BYTES,
    enabledRepos: env.ENABLED_REPOS,
    reviewDraftPRs: env.REVIEW_DRAFT_PRS,
    defaultLanguage: env.DEFAULT_REVIEW_LANGUAGE,
  },
} as const;

export type Config = typeof config;
