import { z } from 'zod';
import type { Octokit } from '@octokit/rest';
import { callClaude } from './claude.js';
import { buildSystemPrompt, buildUserPrompt } from './prompts.js';
import { loadRepoContext } from '../context/conventions.js';
import { fetchPullRequestDiff } from '../context/diff.js';
import { recentReviewsForRepo, saveReview } from '../storage/reviews.js';
import { logger } from '../logger.js';
import { config } from '../config.js';

export const ConcernSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  side: z.literal('RIGHT').default('RIGHT'),
  severity: z.enum(['info', 'low', 'medium', 'high', 'critical']),
  category: z.enum(['bug', 'security', 'performance', 'style', 'architecture']),
  message: z.string().min(1),
  suggestion: z.string().nullable().optional(),
});

export const ReviewResultSchema = z.object({
  summary: z.string().min(1),
  decision: z.enum(['approve', 'request_changes', 'comment']),
  concerns: z.array(ConcernSchema).default([]),
  highlights: z.array(z.string()).default([]),
});

export type Concern = z.infer<typeof ConcernSchema>;
export type ReviewResult = z.infer<typeof ReviewResultSchema>;

export interface ReviewInput {
  octokit: Octokit;
  owner: string;
  repo: string;
  prNumber: number;
}

export interface ReviewOutput {
  review: ReviewResult;
  rawResponse: string;
  metadata: {
    headSha: string;
    title: string;
    author: string;
    isDraft: boolean;
    model: string;
    tokensInput: number;
    tokensOutput: number;
    durationMs: number;
  };
}

/** Strip code fences or stray text Claude may have wrapped JSON in. */
function extractJson(text: string): string {
  const trimmed = text.trim();
  // Match ```json ... ``` or ``` ... ```
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch && fenceMatch[1]) return fenceMatch[1].trim();
  // Otherwise find first { and last }
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

function parseReview(rawText: string): ReviewResult {
  const jsonStr = extractJson(rawText);
  const obj = JSON.parse(jsonStr);
  return ReviewResultSchema.parse(obj);
}

/**
 * Drop concerns that point at lines not present in the PR diff.
 * GitHub rejects review comments on out-of-diff lines.
 */
function filterToCommentableLines(
  concerns: Concern[],
  commentableByFile: Map<string, Set<number>>,
): { kept: Concern[]; dropped: Concern[] } {
  const kept: Concern[] = [];
  const dropped: Concern[] = [];
  for (const c of concerns) {
    const allowed = commentableByFile.get(c.file);
    if (allowed && allowed.has(c.line)) kept.push(c);
    else dropped.push(c);
  }
  return { kept, dropped };
}

const SEVERITY_ORDER = ['info', 'low', 'medium', 'high', 'critical'] as const;

function applyThreshold(concerns: Concern[], threshold: (typeof SEVERITY_ORDER)[number]): Concern[] {
  const minIdx = SEVERITY_ORDER.indexOf(threshold);
  return concerns.filter((c) => SEVERITY_ORDER.indexOf(c.severity) >= minIdx);
}

export async function reviewPullRequest(input: ReviewInput): Promise<ReviewOutput> {
  const { octokit, owner, repo, prNumber } = input;
  logger.info({ owner, repo, prNumber }, 'Starting PR review');

  // 1. Fetch PR metadata
  const { data: pr } = await octokit.pulls.get({ owner, repo, pull_number: prNumber });
  const headSha = pr.head.sha;
  const isDraft = pr.draft ?? false;

  // 2. Load repo conventions from the PR head
  const context = await loadRepoContext(octokit, owner, repo, headSha);

  if (isDraft && (context.config.skipDraftPRs || !config.behavior.reviewDraftPRs)) {
    throw new Error('PR is a draft and skipDraftPRs is enabled');
  }

  // 3. Fetch + filter diff
  const diff = await fetchPullRequestDiff(octokit, owner, repo, prNumber, context.config.ignore);
  if (diff.files.length === 0) {
    throw new Error('No reviewable files in this PR (all excluded or binary)');
  }

  // 4. Recent reviews for memory-lite context
  const pastReviews = recentReviewsForRepo(owner, repo, 5);

  // 5. Build prompts
  const promptInput = {
    owner,
    repo,
    prTitle: pr.title,
    prDescription: pr.body ?? '',
    prAuthor: pr.user?.login ?? 'unknown',
    diff,
    context,
    pastReviews,
  };
  const systemPrompt = buildSystemPrompt(promptInput);
  const userPrompt = buildUserPrompt(promptInput);

  // 6. Call Claude — retry once on parse failure with a strict reminder
  let claudeResult = await callClaude(systemPrompt, userPrompt);
  let review: ReviewResult;
  try {
    review = parseReview(claudeResult.text);
  } catch (err) {
    logger.warn({ err }, 'First Claude response did not parse — retrying with reminder');
    const reminder = userPrompt + '\n\nIMPORTANT: Your previous response was not valid JSON. Respond with ONLY the JSON object — no markdown, no commentary.';
    claudeResult = await callClaude(systemPrompt, reminder);
    review = parseReview(claudeResult.text);
  }

  // 7. Filter concerns: keep only lines actually in the diff
  const commentableByFile = new Map<string, Set<number>>();
  for (const f of diff.files) commentableByFile.set(f.path, f.commentableLines);

  const { kept, dropped } = filterToCommentableLines(review.concerns, commentableByFile);
  if (dropped.length > 0) {
    logger.info({ droppedCount: dropped.length }, 'Dropped out-of-diff concerns');
  }

  // 8. Apply severity threshold
  let finalConcerns = applyThreshold(kept, context.config.severityThreshold);

  // 9. Apply maxComments cap (keep highest severity first)
  finalConcerns.sort(
    (a, b) => SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity),
  );
  if (finalConcerns.length > context.config.maxComments) {
    finalConcerns = finalConcerns.slice(0, context.config.maxComments);
  }

  const filteredReview: ReviewResult = { ...review, concerns: finalConcerns };

  // 10. Persist
  saveReview({
    owner,
    repo,
    prNumber,
    headSha,
    title: pr.title,
    author: pr.user?.login ?? null,
    review: filteredReview,
    model: config.anthropic.model,
    tokensInput: claudeResult.tokensInput,
    tokensOutput: claudeResult.tokensOutput,
    durationMs: claudeResult.durationMs,
    rawResponse: claudeResult.text,
  });

  return {
    review: filteredReview,
    rawResponse: claudeResult.text,
    metadata: {
      headSha,
      title: pr.title,
      author: pr.user?.login ?? 'unknown',
      isDraft,
      model: config.anthropic.model,
      tokensInput: claudeResult.tokensInput,
      tokensOutput: claudeResult.tokensOutput,
      durationMs: claudeResult.durationMs,
    },
  };
}
