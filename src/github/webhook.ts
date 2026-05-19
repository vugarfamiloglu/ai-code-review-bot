import { Webhooks } from '@octokit/webhooks';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { octokitForInstallation } from './client.js';
import { reviewPullRequest } from '../ai/reviewer.js';
import { postReview } from './review.js';

export const webhooks = new Webhooks({ secret: config.github.webhookSecret });

webhooks.onError((err) => {
  logger.error({ err }, 'Webhook handler error');
});

function isRepoEnabled(owner: string, repo: string): boolean {
  if (config.behavior.enabledRepos.length === 0) return true;
  return config.behavior.enabledRepos.includes(`${owner}/${repo}`.toLowerCase());
}

async function handlePullRequest(event: {
  action: string;
  pull_request: {
    number: number;
    draft?: boolean | null;
    head: { sha: string };
    user?: { login: string } | null;
  };
  repository: { owner: { login: string }; name: string };
  installation?: { id: number };
}): Promise<void> {
  const { action, pull_request: pr, repository, installation } = event;

  if (!['opened', 'synchronize', 'reopened', 'ready_for_review'].includes(action)) {
    logger.debug({ action }, 'Ignored PR action');
    return;
  }

  if (!installation?.id) {
    logger.warn('PR event without installation id — skipping');
    return;
  }

  const owner = repository.owner.login;
  const repo = repository.name;
  const prNumber = pr.number;

  if (!isRepoEnabled(owner, repo)) {
    logger.info({ owner, repo }, 'Repo not in ENABLED_REPOS — skipping');
    return;
  }

  if (pr.draft && !config.behavior.reviewDraftPRs) {
    logger.info({ owner, repo, prNumber }, 'PR is a draft — skipping');
    return;
  }

  logger.info({ owner, repo, prNumber, action }, 'Processing PR event');

  try {
    const octokit = await octokitForInstallation(installation.id);
    const result = await reviewPullRequest({ octokit, owner, repo, prNumber });
    const posted = await postReview({
      octokit,
      owner,
      repo,
      prNumber,
      commitId: result.metadata.headSha,
      review: result.review,
    });
    logger.info(
      { owner, repo, prNumber, reviewUrl: posted.htmlUrl, decision: result.review.decision },
      'Review posted',
    );
  } catch (err) {
    logger.error({ err, owner, repo, prNumber }, 'Failed to review PR');
  }
}

webhooks.on('pull_request.opened', ({ payload }) => handlePullRequest(payload));
webhooks.on('pull_request.synchronize', ({ payload }) => handlePullRequest(payload));
webhooks.on('pull_request.reopened', ({ payload }) => handlePullRequest(payload));
webhooks.on('pull_request.ready_for_review', ({ payload }) => handlePullRequest(payload));
