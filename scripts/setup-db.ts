import { initSchema } from '../src/storage/db.js';
import { logger } from '../src/logger.js';

try {
  initSchema();
  logger.info('Database schema is ready');
  process.exit(0);
} catch (err) {
  logger.fatal({ err }, 'Failed to initialize database');
  process.exit(1);
}
