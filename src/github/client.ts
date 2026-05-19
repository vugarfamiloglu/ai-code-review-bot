import { Octokit } from '@octokit/rest';
import { getInstallationToken } from './auth.js';

/**
 * Create an Octokit client authenticated as a specific GitHub App installation.
 * Use this for any API call scoped to a repository (read PR, post review).
 */
export async function octokitForInstallation(installationId: number): Promise<Octokit> {
  const token = await getInstallationToken(installationId);
  return new Octokit({ auth: token });
}

/**
 * Create an Octokit client using a personal access token (PAT).
 * Used by the CLI manual-review mode when no GitHub App is configured.
 */
export function octokitForPat(token: string): Octokit {
  return new Octokit({ auth: token });
}
