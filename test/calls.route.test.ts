import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';

import type { RelayConfig } from '../src/config';
import { createApp } from '../src/app';
import { MockAmiDriver } from '../src/asterisk/MockAmiDriver';
import { QueueRelayService } from '../src/relay/QueueRelayService';
import { InMemoryRelayStore } from '../src/relay/RelayStore';

const RELAY_CONFIG: RelayConfig = {
  agentChannelTech: 'PJSIP',
  relayContext: 'crm-queue-relay',
  relayPriority: 1,
  outboundCallerIdNumber: '+911140000000',
  outboundCallerIdName: 'Buddy Loan',
  agentCallerIdName: 'CRM Lead Call',
  originateTimeoutSeconds: 30,
  defaultCountryCode: '+91',
};

function buildApp(driver: MockAmiDriver, apiKeys: string[] = []) {
  const relay = new QueueRelayService({
    driver,
    store: new InMemoryRelayStore(),
    config: RELAY_CONFIG,
  });
  return { app: createApp({ relay, driver, apiKeys }), relay };
}

describe('HTTP API', () => {
  let driver: MockAmiDriver;

  beforeEach(async () => {
    driver = new MockAmiDriver();
    await driver.connect();
  });

  it('GET /health reports PBX connectivity', async () => {
    const { app } = buildApp(driver);
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', pbxConnected: true });
  });

  it('POST /api/calls/click-to-call queues a call and returns 202', async () => {
    const { app } = buildApp(driver);
    const res = await request(app)
      .post('/api/calls/click-to-call')
      .send({ agentExtension: '1001', customerNumber: '9876543210' });

    expect(res.status).toBe(202);
    expect(res.body.status).toBe('accepted');
    expect(res.body.callId).toBeTruthy();
    expect(res.body.customerNumberMasked).toBe('+9198****3210');
    // Full number must never be returned over the wire.
    expect(JSON.stringify(res.body)).not.toContain('9876543210');
  });

  it('POST validates the request body', async () => {
    const { app } = buildApp(driver);
    const res = await request(app).post('/api/calls/click-to-call').send({ agentExtension: '1001' });
    expect(res.status).toBe(400);
  });

  it('POST returns 400 for an invalid customer number', async () => {
    const { app } = buildApp(driver);
    const res = await request(app)
      .post('/api/calls/click-to-call')
      .send({ agentExtension: '1001', customerNumber: 'nope' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/valid|dialable/i);
  });

  it('POST returns 502 when the PBX rejects the originate', async () => {
    const failing = new MockAmiDriver({ failNext: true, failMessage: 'no channel' });
    await failing.connect();
    const { app } = buildApp(failing);

    const res = await request(app)
      .post('/api/calls/click-to-call')
      .send({ agentExtension: '1001', customerNumber: '9876543210' });

    expect(res.status).toBe(502);
    expect(res.body.status).toBe('failed');
  });

  it('GET /api/calls/:id returns the stored (masked) record', async () => {
    const { app } = buildApp(driver);
    const created = await request(app)
      .post('/api/calls/click-to-call')
      .send({ agentExtension: '1001', customerNumber: '9876543210' });

    const res = await request(app).get(`/api/calls/${created.body.callId}`);
    expect(res.status).toBe(200);
    expect(res.body.callId).toBe(created.body.callId);
    expect(res.body.status).toBe('accepted');
  });

  it('GET /api/calls/:id 404s for an unknown id', async () => {
    const { app } = buildApp(driver);
    const res = await request(app).get('/api/calls/does-not-exist');
    expect(res.status).toBe(404);
  });
});
