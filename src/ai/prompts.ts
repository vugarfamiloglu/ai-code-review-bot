import type { RepoContext } from '../context/conventions.js';
import type { PullRequestDiff } from '../context/diff.js';
import { formatDiffForPrompt } from '../context/diff.js';
import type { StoredReview } from '../storage/reviews.js';

export interface PromptInput {
  owner: string;
  repo: string;
  prTitle: string;
  prDescription: string;
  prAuthor: string;
  diff: PullRequestDiff;
  context: RepoContext;
  pastReviews: StoredReview[];
}

const LANGUAGE_INSTRUCTIONS: Record<string, string> = {
  en: 'Respond in English.',
  az: 'Bütün izahları və təklifləri Azərbaycan dilində yaz. Code və identifier adları toxunulmaz qalsın.',
  ru: 'Все объяснения и предложения пиши на русском. Код и идентификаторы оставь нетронутыми.',
  tr: 'Tüm açıklamaları ve önerileri Türkçe yaz. Kod ve tanımlayıcı adları olduğu gibi bırak.',
};

export function buildSystemPrompt(input: PromptInput): string {
  const { context, owner, repo } = input;
  const languageInstruction = LANGUAGE_INSTRUCTIONS[context.config.language] ?? LANGUAGE_INSTRUCTIONS.en;

  const focusList = context.config.focus.join(', ');
  const severityList = ['info', 'low', 'medium', 'high', 'critical']
    .slice(['info', 'low', 'medium', 'high', 'critical'].indexOf(context.config.severityThreshold));

  return [
    `You are a senior software engineer reviewing a Pull Request on the GitHub repository ${owner}/${repo}.`,
    '',
    'Your job is to find substantive issues — bugs, security vulnerabilities, performance problems, and architectural mismatches — not stylistic nits.',
    'You speak directly and concisely. You praise good work where it exists, but you do not flatter.',
    '',
    '── REVIEW PRINCIPLES ──',
    `1. Focus exclusively on these categories: ${focusList}.`,
    `2. Only report concerns at severity ≥ ${context.config.severityThreshold} (allowed: ${severityList.join(', ')}).`,
    `3. Cap your inline concerns at ${context.config.maxComments} items. Drop the least important if you exceed.`,
    '4. Every concern must point at a specific file path and a specific line number that is in the PR diff (RIGHT side, new file numbering).',
    '5. Do not invent issues. If the PR is good, say so and approve.',
    '6. Prefer one strong concern over three weak ones.',
    '7. ' + languageInstruction,
    '',
    '── OUTPUT FORMAT ──',
    'You MUST respond with a single JSON object — no prose before or after, no markdown fences. The schema:',
    '',
    '```',
    '{',
    '  "summary": string,            // 1-3 sentences explaining what this PR does',
    '  "decision": "approve" | "request_changes" | "comment",',
    '  "concerns": [',
    '    {',
    '      "file": string,           // exact file path from the diff',
    '      "line": number,           // line in the NEW file (RIGHT side)',
    '      "side": "RIGHT",          // always RIGHT for new code',
    '      "severity": "info"|"low"|"medium"|"high"|"critical",',
    '      "category": "bug"|"security"|"performance"|"style"|"architecture",',
    '      "message": string,        // plain-English explanation (what + why)',
    '      "suggestion": string|null // optional concrete fix; null if not applicable',
    '    }',
    '  ],',
    '  "highlights": [string]         // 0-3 things the PR does WELL (encouraging tone)',
    '}',
    '```',
    '',
    'Decision guide:',
    ' - "request_changes" → at least one critical or high severity concern',
    ' - "comment" → mostly medium / low concerns; not blocking',
    ' - "approve" → no significant issues; concerns array may still contain "info" notes',
  ].join('\n');
}

export function buildUserPrompt(input: PromptInput): string {
  const { context, prTitle, prDescription, prAuthor, diff, pastReviews } = input;

  const sections: string[] = [];

  if (context.claudeMd) {
    sections.push('## Project conventions (from CLAUDE.md)\n\n' + context.claudeMd);
  }
  if (context.architectureMd) {
    sections.push('## Architecture notes (from ARCHITECTURE.md)\n\n' + context.architectureMd);
  }

  if (pastReviews.length > 0) {
    const past = pastReviews
      .map((r, i) => `${i + 1}. PR #${r.pr_number} (${r.decision}): ${r.summary}`)
      .join('\n');
    sections.push('## Recent reviews on this repo (for consistency)\n\n' + past);
  }

  sections.push(
    '## Pull Request',
    '',
    `**Title:** ${prTitle}`,
    `**Author:** ${prAuthor}`,
    '',
    '**Description:**',
    prDescription || '_(no description)_',
  );

  // Provide commentable lines as guidance
  const commentableSummary = diff.files
    .map((f) => {
      const lines = Array.from(f.commentableLines).sort((a, b) => a - b);
      const compact = lines.length > 20 ? `${lines.slice(0, 20).join(', ')} ... (+${lines.length - 20})` : lines.join(', ');
      return `- ${f.path}: lines ${compact}`;
    })
    .join('\n');
  sections.push('## Commentable lines (you may only comment on these)\n\n' + (commentableSummary || '_(none)_'));

  sections.push('## Diff\n\n' + formatDiffForPrompt(diff));

  sections.push(
    '## Your task',
    '',
    'Review the diff and respond with the JSON object as specified in the system prompt. JSON only.',
  );

  return sections.join('\n\n');
}
