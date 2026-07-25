import { createApp } from './app';
import { createDriver } from './asterisk/createDriver';
import { loadConfig } from './config';
import { logger } from './logger';
import { QueueRelayService } from './relay/QueueRelayService';
import { InMemoryRelayStore } from './relay/RelayStore';

async function main(): Promise<void> {
  const config = loadConfig();
  const driver = createDriver(config);
  await driver.connect();

  const relay = new QueueRelayService({
    driver,
    store: new InMemoryRelayStore(),
    config: config.relay,
  });

  const app = createApp({ relay, driver });
  const server = app.listen(config.port, () => {
    logger.info('CRM queue relay listening', {
      port: config.port,
      driver: config.driver,
    });
  });

  const shutdown = (signal: string) => {
    logger.info('Shutting down', { signal });
    server.close(async () => {
      await driver.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error('Fatal startup error', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
