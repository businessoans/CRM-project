import { createApp } from './app';
import { createDriver } from './asterisk/createDriver';
import { loadConfig } from './config';
import { logger } from './logger';
import { assertAuthConfigured } from './middleware/apiKeyAuth';
import { AgentDirectory } from './relay/AgentDirectory';
import { QueueRelayService } from './relay/QueueRelayService';
import { InMemoryRelayStore } from './relay/RelayStore';

async function main(): Promise<void> {
  const config = loadConfig();

  // Fail closed: never run against a real trunk without API-key auth.
  assertAuthConfigured(config.driver, config.auth.apiKeys);

  const driver = createDriver(config);
  await driver.connect();

  const agentDirectory = new AgentDirectory(config.relay.agentDidMap, config.relay.didRange);
  for (const bad of agentDirectory.outOfRangeEntries()) {
    logger.warn('Agent DID is outside the configured carrier range', {
      agentExtension: bad.agentExtension,
      did: bad.did,
    });
  }

  const relay = new QueueRelayService({
    driver,
    store: new InMemoryRelayStore(),
    config: config.relay,
    agentDirectory,
  });

  const app = createApp({ relay, driver, apiKeys: config.auth.apiKeys });
  const server = app.listen(config.port, () => {
    logger.info('CRM queue relay listening', {
      port: config.port,
      driver: config.driver,
      authEnabled: config.auth.apiKeys.length > 0,
      agentDids: Object.keys(config.relay.agentDidMap).length,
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
