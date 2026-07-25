import { beforeEach, describe, expect, it } from 'vitest';

import type { RelayConfig } from '../src/config';
import { MockAmiDriver } from '../src/asterisk/MockAmiDriver';
import { AgentDirectory } from '../src/relay/AgentDirectory';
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
  agentDidMap: {},
};

function makeService(driver: MockAmiDriver, agentDirectory?: AgentDirectory) {
  let counter = 0;
  return new QueueRelayService({
    driver,
    store: new InMemoryRelayStore(),
    config: RELAY_CONFIG,
    agentDirectory,
    idGenerator: () => `call-${++counter}`,
    now: () => new Date('2026-07-25T00:00:00.000Z'),
  });
}

describe('QueueRelayService.placeCall', () => {
  let driver: MockAmiDriver;

  beforeEach(async () => {
    driver = new MockAmiDriver();
    await driver.connect();
  });

  it('originates the agent leg first with a customer-facing DID', async () => {
    const relay = makeService(driver);
    const result = await relay.placeCall({
      agentExtension: '1001',
      customerNumber: '9876543210',
    });

    expect(result.status).toBe('accepted');
    expect(driver.calls).toHaveLength(1);

    const originate = driver.calls[0];
    // Agent leg rings first.
    expect(originate.agentChannel).toBe('PJSIP/1001');
    // Customer is reached via the relay dialplan context, not directly.
    expect(originate.context).toBe('crm-queue-relay');
    expect(originate.exten).toBe('+919876543210');
    // The customer sees the Airtel DID, never the agent extension.
    expect(originate.callerIdNumber).toBe('+911140000000');
    expect(originate.callerIdName).toBe('Buddy Loan');
  });

  it('never exposes the raw customer number to the agent leg', async () => {
    const relay = makeService(driver);
    await relay.placeCall({ agentExtension: '1001', customerNumber: '+919876543210' });

    const originate = driver.calls[0];
    // The agent-facing CallerID must not contain the customer number.
    expect(originate.callerIdName).not.toContain('9876543210');
    expect(originate.callerIdNumber).not.toContain('9876543210');
    // The agent handset label comes from a variable, not the lead's number.
    expect(originate.channelVariables.CRM_AGENT_CLID).toBe('CRM Lead Call');
  });

  it('passes CRM correlation ids as channel variables', async () => {
    const relay = makeService(driver);
    const result = await relay.placeCall({
      agentExtension: '1001',
      customerNumber: '9876543210',
      crmReference: 'lead-42',
    });

    const originate = driver.calls[0];
    expect(originate.channelVariables.CRM_CALL_ID).toBe(result.callId);
    expect(originate.channelVariables.CRM_REFERENCE).toBe('lead-42');
    expect(originate.actionId).toBe(result.callId);
  });

  it('returns only masked numbers to the caller', async () => {
    const relay = makeService(driver);
    const result = await relay.placeCall({
      agentExtension: '1001',
      customerNumber: '9876543210',
    });

    expect(result.customerNumberMasked).toBe('+9198****3210');
    // The full number must not appear anywhere in the response object.
    expect(JSON.stringify(result)).not.toContain('9876543210');
  });

  it('records the call so it can be polled, without storing raw numbers', async () => {
    const relay = makeService(driver);
    const { callId } = await relay.placeCall({
      agentExtension: '1001',
      customerNumber: '9876543210',
    });

    const record = relay.getCall(callId);
    expect(record?.status).toBe('accepted');
    expect(JSON.stringify(record)).not.toContain('9876543210');
  });

  it('marks the call failed when the PBX rejects the originate', async () => {
    const failing = new MockAmiDriver({ failNext: true, failMessage: 'Extension not registered' });
    await failing.connect();
    const relay = makeService(failing);

    const result = await relay.placeCall({
      agentExtension: '1001',
      customerNumber: '9876543210',
    });

    expect(result.status).toBe('failed');
    expect(result.message).toBe('Extension not registered');
    expect(relay.getCall(result.callId)?.status).toBe('failed');
  });

  it('marks the call failed when the driver throws', async () => {
    const throwing = new MockAmiDriver();
    // not connected -> originate throws
    const relay = makeService(throwing);

    const result = await relay.placeCall({
      agentExtension: '1001',
      customerNumber: '9876543210',
    });

    expect(result.status).toBe('failed');
    expect(relay.getCall(result.callId)?.status).toBe('failed');
  });

  it('presents the pilot DID when the agent has no mapping', async () => {
    const relay = makeService(driver, new AgentDirectory({ '2002': '+911140000001' }));
    await relay.placeCall({ agentExtension: '1001', customerNumber: '9876543210' });
    // 1001 is unmapped -> falls back to the configured pilot.
    expect(driver.calls[0].callerIdNumber).toBe('+911140000000');
  });

  it("presents the agent's own DID when mapped", async () => {
    const relay = makeService(driver, new AgentDirectory({ '1001': '+911140000001' }));
    await relay.placeCall({ agentExtension: '1001', customerNumber: '9876543210' });
    expect(driver.calls[0].callerIdNumber).toBe('+911140000001');
    expect(driver.calls[0].channelVariables.CRM_OUTBOUND_CLID).toBe('+911140000001');
  });

  it('lets an explicit per-request DID override the mapping', async () => {
    const relay = makeService(driver, new AgentDirectory({ '1001': '+911140000001' }));
    await relay.placeCall({
      agentExtension: '1001',
      customerNumber: '9876543210',
      outboundCallerIdNumber: '+911140000009',
    });
    expect(driver.calls[0].callerIdNumber).toBe('+911140000009');
  });

  it('rejects an invalid customer number before touching the PBX', async () => {
    const relay = makeService(driver);
    await expect(
      relay.placeCall({ agentExtension: '1001', customerNumber: 'not-a-number' }),
    ).rejects.toThrow(/valid|dialable/i);
    expect(driver.calls).toHaveLength(0);
  });
});
