import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';

import type { RelayConfig } from '../src/config';
import { createApp } from '../src/app';
import { assertAuthConfigured } from '../src/middleware/apiKeyAuth';
import { MockAmiDriver } from '../src/asterisk/MockAmiDriver';
import { QueueRelayService } from '../src/relay/QueueRelayService';
import { InMemoryRelayStore } from '../src/relay/RelayStore';

const RELAY_CONFIG: RelayConfig = {
  agentChannelTech: 'PJSIP',
  relayContext: 'crm-queue-relay',
  relayPriority: 1,
  outboundCallerIdNumber: '+911140000000',
  outboundCallerIdName: 'Example Corp',
  agentCallerIdName: 'CRM Lead Call',
  originateTimeoutSeconds: 30,
  defaultCountryCode: '+91',
  agentDidMap: {},
};

function buildApp(driver: MockAmiDriver, apiKeys: string[]) {
  const relay = new QueueRelayService({
    driver,
    store: new InMemoryRelayStore(),
    config: RELAY_CONFIG,
  });
  return createApp({ relay, driver, apiKeys });
}

const BODY = { agentExtension: '1001', customerNumber: '9876543210' };

describe('API-key auth', () => {
  let driver: MockAmiDriver;

  beforeEach(async () => {
    driver = new MockAmiDriver();
    await driver.connect();
  });

  it('rejects a call with no key when keys are configured', async () => {
    const app = buildApp(driver, ['secret-key']);
    const res = await request(app).post('/api/calls/click-to-call').send(BODY);
    expect(res.status).toBe(401);
    expect(driver.calls).toHaveLength(0);
  });

  it('rejects a call with the wrong key', async () => {
    const app = buildApp(driver, ['secret-key']);
    const res = await request(app)
      .post('/api/calls/click-to-call')
      .set('X-API-Key', 'wrong-key')
      .send(BODY);
    expect(res.status).toBe(403);
    expect(driver.calls).toHaveLength(0);
  });

  it('accepts a call with a valid X-API-Key header', async () => {
    const app = buildApp(driver, ['secret-key']);
    const res = await request(app)
      .post('/api/calls/click-to-call')
      .set('X-API-Key', 'secret-key')
      .send(BODY);
    expect(res.status).toBe(202);
    expect(driver.calls).toHaveLength(1);
  });

  it('accepts a call with a valid Authorization: Bearer header', async () => {
    const app = buildApp(driver, ['secret-key']);
    const res = await request(app)
      .post('/api/calls/click-to-call')
      .set('Authorization', 'Bearer secret-key')
      .send(BODY);
    expect(res.status).toBe(202);
  });

  it('allows all requests when no keys are configured (dev/mock)', async () => {
    const app = buildApp(driver, []);
    const res = await request(app).post('/api/calls/click-to-call').send(BODY);
    expect(res.status).toBe(202);
  });

  it('leaves /health unauthenticated', async () => {
    const app = buildApp(driver, ['secret-key']);
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
  });
});

describe('assertAuthConfigured', () => {
  it('throws when ami mode has no keys', () => {
    expect(() => assertAuthConfigured('ami', [])).toThrow(/toll-fraud|API_KEYS/i);
  });

  it('permits ami mode with keys', () => {
    expect(() => assertAuthConfigured('ami', ['k'])).not.toThrow();
  });

  it('permits mock mode without keys', () => {
    expect(() => assertAuthConfigured('mock', [])).not.toThrow();
  });
});
