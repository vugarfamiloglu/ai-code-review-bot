import Fastify from 'fastify';
import { config } from './config.js';
import { logger } from './logger.js';
import { initSchema } from './storage/db.js';
import { listReviewsForRepo } from './storage/reviews.js';
import { webhooks } from './github/webhook.js';

async function start(): Promise<void> {
  initSchema();

  const app = Fastify({
    logger: false,
    bodyLimit: 10 * 1024 * 1024, // 10 MB for big diff webhooks
  });

  // Health
  app.get('/health', async () => ({ status: 'ok', uptime: process.uptime() }));

  // Recent reviews for a repo
  app.get<{ Params: { owner: string; repo: string } }>(
    '/reviews/:owner/:repo',
    async (request) => {
      const { owner, repo } = request.params;
      return { reviews: listReviewsForRepo(owner, repo, 50) };
    },
  );

  // GitHub webhook — raw body required for signature verification
  app.post(
    '/webhook',
    {
      config: { rawBody: true },
    },
    async (request, reply) => {
      const id = request.headers['x-github-delivery'] as string | undefined;
      const name = request.headers['x-github-event'] as string | undefined;
      const signature = request.headers['x-hub-signature-256'] as string | undefined;

      if (!id || !name || !signature) {
        logger.warn({ id, name, hasSig: !!signature }, 'Missing required webhook headers');
        return reply.status(400).send({ error: 'Missing required headers' });
      }

      // Fastify gives us request.body parsed; we need the raw text for HMAC.
      // Easiest: re-serialize. Webhooks library accepts the parsed JSON via verify+receive.
      const payload =
        typeof request.body === 'string' ? request.body : JSON.stringify(request.body);

      try {
        await webhooks.verifyAndReceive({
          id,
          name: name as Parameters<typeof webhooks.verifyAndReceive>[0]['name'],
          signature,
          payload,
        });
      } catch (err) {
        logger.error({ err }, 'Failed to verify webhook signature');
        return reply.status(401).send({ error: 'Invalid signature' });
      }

      return reply.status(202).send({ ok: true });
    },
  );

  try {
    await app.listen({ port: config.server.port, host: config.server.host });
    logger.info(
      { port: config.server.port, host: config.server.host, env: config.server.nodeEnv },
      'AI Code Review Bot listening',
    );
  } catch (err) {
    logger.error({ err }, 'Failed to start server');
    process.exit(1);
  }
}

process.on('unhandledRejection', (reason) => {
  logger.error({ reason }, 'Unhandled promise rejection');
});

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});

start().catch((err) => {
  logger.fatal({ err }, 'Startup error');
  process.exit(1);
});
