import { db } from './db.js';
import type { ReviewResult } from '../ai/reviewer.js';

export interface StoredReview {
  id: number;
  owner: string;
  repo: string;
  pr_number: number;
  head_sha: string;
  title: string | null;
  author: string | null;
  decision: string;
  summary: string;
  concerns_count: number;
  highlights_count: number;
  model: string;
  tokens_input: number | null;
  tokens_output: number | null;
  duration_ms: number | null;
  raw_response: string | null;
  created_at: string;
}

export interface SaveReviewInput {
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
  title: string | null;
  author: string | null;
  review: ReviewResult;
  model: string;
  tokensInput: number | null;
  tokensOutput: number | null;
  durationMs: number;
  rawResponse: string;
}

const insertStmt = db.prepare(`
  INSERT OR REPLACE INTO reviews (
    owner, repo, pr_number, head_sha,
    title, author, decision, summary,
    concerns_count, highlights_count,
    model, tokens_input, tokens_output, duration_ms,
    raw_response
  ) VALUES (
    @owner, @repo, @prNumber, @headSha,
    @title, @author, @decision, @summary,
    @concernsCount, @highlightsCount,
    @model, @tokensInput, @tokensOutput, @durationMs,
    @rawResponse
  )
`);

export function saveReview(input: SaveReviewInput): number {
  const result = insertStmt.run({
    owner: input.owner,
    repo: input.repo,
    prNumber: input.prNumber,
    headSha: input.headSha,
    title: input.title,
    author: input.author,
    decision: input.review.decision,
    summary: input.review.summary,
    concernsCount: input.review.concerns.length,
    highlightsCount: input.review.highlights.length,
    model: input.model,
    tokensInput: input.tokensInput,
    tokensOutput: input.tokensOutput,
    durationMs: input.durationMs,
    rawResponse: input.rawResponse,
  });
  return Number(result.lastInsertRowid);
}

const recentForRepoStmt = db.prepare(`
  SELECT * FROM reviews
  WHERE owner = ? AND repo = ?
  ORDER BY created_at DESC
  LIMIT ?
`);

export function recentReviewsForRepo(owner: string, repo: string, limit = 5): StoredReview[] {
  return recentForRepoStmt.all(owner, repo, limit) as StoredReview[];
}

const listForRepoStmt = db.prepare(`
  SELECT id, owner, repo, pr_number, head_sha, title, author,
         decision, summary, concerns_count, highlights_count,
         model, tokens_input, tokens_output, duration_ms, created_at
  FROM reviews
  WHERE owner = ? AND repo = ?
  ORDER BY created_at DESC
  LIMIT ?
`);

export function listReviewsForRepo(owner: string, repo: string, limit = 50): Omit<StoredReview, 'raw_response'>[] {
  return listForRepoStmt.all(owner, repo, limit) as Omit<StoredReview, 'raw_response'>[];
}
