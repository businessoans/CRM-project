import express, { type Express, type NextFunction, type Request, type Response } from 'express';

import { logger } from './logger';
import { createCallsRouter } from './routes/calls';
import type { QueueRelayService } from './relay/QueueRelayService';
import type { AsteriskDriver } from './asterisk/types';

export interface AppDeps {
  relay: QueueRelayService;
  driver: AsteriskDriver;
}

/**
 * Build the Express app. Kept separate from `listen()` so tests can drive it
 * with supertest without binding a port.
 */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      pbxConnected: deps.driver.isConnected(),
    });
  });

  app.use('/api/calls', createCallsRouter(deps.relay));

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Centralised error handler — never leak stack traces or raw numbers.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : 'Internal error';
    logger.error('Unhandled request error', { error: message });
    res.status(500).json({ error: 'Internal error' });
  });

  return app;
}
