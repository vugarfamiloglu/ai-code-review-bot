/**
 * Manual review CLI.
 *
 * Usage:
 *   npm run review -- https://github.com/owner/repo/pull/123
 *   npm run review -- https://github.com/owner/repo/pull/123 --dry-run
 *
 * Auth options (one of):
 *   - GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY_PATH (uses the installation that has this repo)
 *   - GITHUB_TOKEN env var (a personal access token with `repo` scope)
 */
import { logger } from '../src/logger.js';
import { initSchema } from '../src/storage/db.js';
import { reviewPullRequest } from '../src/ai/reviewer.js';
import { postReview } from '../src/github/review.js';
import { octokitForInstallation, octokitForPat } from '../src/github/client.js';
import { Octokit } from '@octokit/rest';
import { appAuth } from '../src/github/auth.js';

interface ParsedArgs {
  url: string;
  dryRun: boolean;
}

function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const url = args.find((a) => a.startsWith('http'));
  if (!url) {
    console.error('Usage: npm run review -- <PR URL> [--dry-run]');
    process.exit(1);
  }
  return { url, dryRun: args.includes('--dry-run') };
}

function parsePrUrl(url: string): { owner: string; repo: string; number: number } {
  const match = url.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  if (!match) {
    console.error('Invalid GitHub PR URL. Expected: https://github.com/owner/repo/pull/123');
    process.exit(1);
  }
  return { owner: match[1]!, repo: match[2]!, number: parseInt(match[3]!, 10) };
}

async function resolveOctokit(owner: string, repo: string): Promise<Octokit> {
  // Prefer PAT if set — simpler for one-off reviews
  const pat = process.env.GITHUB_TOKEN;
  if (pat) {
    logger.info('Using GITHUB_TOKEN for authentication');
    return octokitForPat(pat);
  }

  // Otherwise resolve the installation that owns this repo
  logger.info('No GITHUB_TOKEN found — resolving GitHub App installation for repo');
  const { token: jwt } = await appAuth({ type: 'app' });
  const appOctokit = new Octokit({ auth: jwt });
  const { data: installation } = await appOctokit.apps.getRepoInstallation({ owner, repo });
  return octokitForInstallation(installation.id);
}

async function main(): Promise<void> {
  initSchema();
  const { url, dryRun } = parseArgs(process.argv);
  const { owner, repo, number } = parsePrUrl(url);

  logger.info({ owner, repo, number, dryRun }, 'Reviewing PR');

  const octokit = await resolveOctokit(owner, repo);
  const result = await reviewPullRequest({ octokit, owner, repo, prNumber: number });

  console.log('\n══════════════════════════════════════════════════════');
  console.log('REVIEW RESULT');
  console.log('══════════════════════════════════════════════════════');
  console.log('Decision:', result.review.decision);
  console.log('\nSummary:');
  console.log(result.review.summary);

  if (result.review.concerns.length > 0) {
    console.log(`\nConcerns (${result.review.concerns.length}):`);
    for (const c of result.review.concerns) {
      console.log(`\n  [${c.severity}/${c.category}] ${c.file}:${c.line}`);
      console.log(`  ${c.message}`);
      if (c.suggestion) console.log(`  Suggestion:\n    ${c.suggestion.split('\n').join('\n    ')}`);
    }
  }

  if (result.review.highlights.length > 0) {
    console.log('\nHighlights:');
    for (const h of result.review.highlights) console.log(`  + ${h}`);
  }

  console.log('\nMetadata:', {
    model: result.metadata.model,
    tokensInput: result.metadata.tokensInput,
    tokensOutput: result.metadata.tokensOutput,
    durationMs: result.metadata.durationMs,
  });

  if (dryRun) {
    console.log('\n(dry-run mode — not posting to GitHub)');
    return;
  }

  const posted = await postReview({
    octokit,
    owner,
    repo,
    prNumber: number,
    commitId: result.metadata.headSha,
    review: result.review,
  });
  console.log(`\nReview posted: ${posted.htmlUrl}`);
}

main().catch((err) => {
  logger.fatal({ err }, 'CLI review failed');
  process.exit(1);
});
