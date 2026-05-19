import { z } from 'zod';
import type { Octokit } from '@octokit/rest';
import { logger } from '../logger.js';
import { config } from '../config.js';

export const RepoConfigSchema = z.object({
  ignore: z.array(z.string()).default([
    '*.lock',
    'package-lock.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'composer.lock',
    '*.min.js',
    '*.min.css',
    '*.snap',
    'dist/**',
    'build/**',
    '.next/**',
    'node_modules/**',
    'vendor/**',
  ]),
  focus: z
    .array(z.enum(['bug', 'security', 'performance', 'style', 'architecture']))
    .default(['bug', 'security', 'performance', 'architecture']),
  severityThreshold: z.enum(['info', 'low', 'medium', 'high', 'critical']).default('low'),
  maxComments: z.number().int().positive().max(50).default(20),
  language: z.enum(['en', 'az', 'ru', 'tr']).default('en'),
  skipDraftPRs: z.boolean().default(false),
});

export type RepoConfig = z.infer<typeof RepoConfigSchema>;

export interface RepoContext {
  config: RepoConfig;
  claudeMd: string | null;
  architectureMd: string | null;
}

const CONFIG_FILE = '.codereviewrc.json';
const CLAUDE_FILE = 'CLAUDE.md';
const ARCH_FILE = 'ARCHITECTURE.md';

async function fetchFile(
  octokit: Octokit,
  owner: string,
  repo: string,
  path: string,
  ref: string,
): Promise<string | null> {
  try {
    const { data } = await octokit.repos.getContent({ owner, repo, path, ref });
    if (Array.isArray(data) || data.type !== 'file') return null;
    return Buffer.from(data.content, 'base64').toString('utf8');
  } catch (err: unknown) {
    const status = (err as { status?: number }).status;
    if (status === 404) return null;
    logger.warn({ err, owner, repo, path }, 'Failed to fetch repo file');
    return null;
  }
}

export async function loadRepoContext(
  octokit: Octokit,
  owner: string,
  repo: string,
  ref: string,
): Promise<RepoContext> {
  const [configRaw, claudeMd, architectureMd] = await Promise.all([
    fetchFile(octokit, owner, repo, CONFIG_FILE, ref),
    fetchFile(octokit, owner, repo, CLAUDE_FILE, ref),
    fetchFile(octokit, owner, repo, ARCH_FILE, ref),
  ]);

  let parsedConfig: RepoConfig;
  if (configRaw) {
    try {
      parsedConfig = RepoConfigSchema.parse(JSON.parse(configRaw));
    } catch (err) {
      logger.warn({ err, owner, repo }, 'Invalid .codereviewrc.json — falling back to defaults');
      parsedConfig = RepoConfigSchema.parse({});
    }
  } else {
    parsedConfig = RepoConfigSchema.parse({
      language: config.behavior.defaultLanguage,
    });
  }

  return {
    config: parsedConfig,
    claudeMd: claudeMd ? truncate(claudeMd, 6000) : null,
    architectureMd: architectureMd ? truncate(architectureMd, 6000) : null,
  };
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + '\n\n[... truncated ...]';
}
