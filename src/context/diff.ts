import parseDiff from 'parse-diff';
import micromatch from 'micromatch';
import type { Octokit } from '@octokit/rest';
import { logger } from '../logger.js';
import { config } from '../config.js';

export interface ChangedFile {
  path: string;
  status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
  patch: string | null;
  /** Map of new-file line numbers to lines we can comment on (RIGHT side). */
  commentableLines: Set<number>;
}

export interface PullRequestDiff {
  files: ChangedFile[];
  totalBytes: number;
  truncated: boolean;
}

const BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff',
  'mp4', 'mov', 'webm', 'mkv', 'avi',
  'mp3', 'wav', 'ogg', 'flac',
  'pdf', 'zip', 'tar', 'gz', '7z', 'rar',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'exe', 'dll', 'so', 'dylib', 'class', 'jar',
]);

function isLikelyBinary(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase();
  return ext ? BINARY_EXTENSIONS.has(ext) : false;
}

function isExcludedByConfig(path: string, ignore: string[]): boolean {
  return micromatch.isMatch(path, ignore, { dot: true });
}

/**
 * Extract the set of line numbers in the NEW file that are part of the patch.
 * GitHub only lets us post review comments on those lines.
 */
function extractCommentableLines(patch: string): Set<number> {
  const lines = new Set<number>();
  const parsed = parseDiff(patch);
  for (const file of parsed) {
    for (const chunk of file.chunks) {
      for (const change of chunk.changes) {
        if (change.type === 'add' || change.type === 'normal') {
          // parse-diff names: AddChange has ln, NormalChange has ln2 (right side)
          const ln = (change as { ln?: number; ln2?: number }).ln ?? (change as { ln2?: number }).ln2;
          if (typeof ln === 'number') lines.add(ln);
        }
      }
    }
  }
  return lines;
}

export async function fetchPullRequestDiff(
  octokit: Octokit,
  owner: string,
  repo: string,
  prNumber: number,
  ignorePatterns: string[],
): Promise<PullRequestDiff> {
  const files: ChangedFile[] = [];
  let totalBytes = 0;
  let truncated = false;

  // GitHub paginates at 30 files/page; collect up to 300 files
  const iterator = octokit.paginate.iterator(octokit.pulls.listFiles, {
    owner,
    repo,
    pull_number: prNumber,
    per_page: 100,
  });

  for await (const { data: page } of iterator) {
    for (const f of page) {
      if (isLikelyBinary(f.filename)) continue;
      if (isExcludedByConfig(f.filename, ignorePatterns)) continue;
      if (!f.patch) continue; // GitHub omits patch for very large diffs

      const bytes = Buffer.byteLength(f.patch, 'utf8');
      if (totalBytes + bytes > config.behavior.maxDiffSizeBytes) {
        truncated = true;
        logger.warn(
          { owner, repo, prNumber, totalBytes, bytes },
          'Diff too large — truncating remaining files',
        );
        break;
      }
      totalBytes += bytes;

      // parse-diff needs full diff header; reconstruct
      const fullPatch = `diff --git a/${f.filename} b/${f.filename}\n--- a/${f.filename}\n+++ b/${f.filename}\n${f.patch}`;
      const commentableLines = extractCommentableLines(fullPatch);

      files.push({
        path: f.filename,
        status: f.status as ChangedFile['status'],
        additions: f.additions,
        deletions: f.deletions,
        patch: f.patch,
        commentableLines,
      });
    }
    if (truncated) break;
  }

  return { files, totalBytes, truncated };
}

/** Build a compact textual representation of the diff for the prompt. */
export function formatDiffForPrompt(diff: PullRequestDiff): string {
  if (diff.files.length === 0) return '(no reviewable files)';

  const parts: string[] = [];
  for (const f of diff.files) {
    parts.push(`### File: ${f.path}`);
    parts.push(`Status: ${f.status} | +${f.additions} / -${f.deletions}`);
    parts.push('```diff');
    parts.push(f.patch ?? '');
    parts.push('```');
    parts.push('');
  }
  if (diff.truncated) {
    parts.push('[Note: diff truncated due to size — additional files not shown.]');
  }
  return parts.join('\n');
}
