import pino from 'pino';
import { config } from './config.js';

export const logger = pino({
  level: config.server.logLevel,
  ...(config.server.isProd
    ? {}
    : {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:HH:MM:ss.l',
            ignore: 'pid,hostname',
          },
        },
      }),
});

export type Logger = typeof logger;
