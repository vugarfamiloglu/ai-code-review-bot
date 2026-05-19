import { createAppAuth } from '@octokit/auth-app';
import { config } from '../config.js';

export const appAuth = createAppAuth({
  appId: config.github.appId,
  privateKey: config.github.privateKey,
});

/**
 * Obtain a short-lived installation token for API calls scoped to one installation
 * (i.e. one user / org that installed the GitHub App).
 */
export async function getInstallationToken(installationId: number): Promise<string> {
  const { token } = await appAuth({ type: 'installation', installationId });
  return token;
}
