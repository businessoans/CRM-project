import { randomUUID } from 'node:crypto';

import type { RelayConfig } from '../config';
import { logger } from '../logger';
import type { AsteriskDriver, OriginateRequest } from '../asterisk/types';
import type { AgentDirectory } from './AgentDirectory';
import {
  assertValidExtension,
  maskNumber,
  normalizeE164,
} from './phone';
import type { RelayCallRecord, RelayStore } from './RelayStore';

/** What the CRM sends when an agent clicks "Call" on a lead. */
export interface PlaceCallInput {
  /** The agent's PBX extension, e.g. "1001". */
  agentExtension: string;
  /** The customer's phone number, in any reasonable format. */
  customerNumber: string;
  /**
   * Optional override for the DID presented to the customer (defaults to the
   * configured Airtel outbound CLI). Handy for multi-brand setups.
   */
  outboundCallerIdNumber?: string;
  /** Optional CRM-side reference (lead id, ticket id) for CDR correlation. */
  crmReference?: string;
}

/**
 * The sanitized result returned to the CRM.
 *
 * Note what is NOT here: the raw customer number, the agent's full channel,
 * or the outbound DID. The CRM initiated the call; it does not need — and must
 * not be handed — a clean copy of the counterparty number to display.
 */
export interface PlaceCallResult {
  callId: string;
  status: RelayCallRecord['status'];
  agentExtensionMasked: string;
  customerNumberMasked: string;
  message: string;
}

export interface QueueRelayDeps {
  driver: AsteriskDriver;
  store: RelayStore;
  config: RelayConfig;
  /** Optional per-agent DID directory; falls back to the pilot when absent. */
  agentDirectory?: AgentDirectory;
  /** Injectable for deterministic tests. */
  idGenerator?: () => string;
  now?: () => Date;
}

/**
 * Core of the feature: turns a "click to call" into a privacy-preserving,
 * two-leg PBX call.
 *
 * Flow:
 *   1. Validate + normalise the agent extension and customer number.
 *   2. Mint a `callId` and record it (masked) in the store.
 *   3. Ask the driver to originate the AGENT leg first, showing the agent a
 *      generic CallerID name (never the lead's number).
 *   4. The dialplan `RELAY_CONTEXT` then dials the customer, presenting the
 *      Airtel DID (never the agent's extension).
 *   5. Return a sanitized result to the CRM.
 *
 * Neither party ever receives the other's raw number, and the raw customer
 * number is never written to the store, the logs, or the HTTP response.
 */
export class QueueRelayService {
  private readonly driver: AsteriskDriver;
  private readonly store: RelayStore;
  private readonly cfg: RelayConfig;
  private readonly agentDirectory?: AgentDirectory;
  private readonly newId: () => string;
  private readonly now: () => Date;

  constructor(deps: QueueRelayDeps) {
    this.driver = deps.driver;
    this.store = deps.store;
    this.cfg = deps.config;
    this.agentDirectory = deps.agentDirectory;
    this.newId = deps.idGenerator ?? (() => randomUUID());
    this.now = deps.now ?? (() => new Date());
  }

  async placeCall(input: PlaceCallInput): Promise<PlaceCallResult> {
    const agentExtension = assertValidExtension(input.agentExtension);
    const customerE164 = normalizeE164(input.customerNumber, this.cfg.defaultCountryCode);

    const callId = this.newId();
    const timestamp = this.now().toISOString();
    const agentExtensionMasked = maskNumber(agentExtension);
    const customerNumberMasked = maskNumber(customerE164);

    this.store.create({
      callId,
      status: 'originating',
      agentExtensionMasked,
      customerNumberMasked,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    // Outbound caller-ID precedence:
    //   1. explicit per-request override
    //   2. the agent's own DID from the directory
    //   3. the configured pilot number (fallback)
    const outboundCallerIdNumber =
      input.outboundCallerIdNumber ??
      this.agentDirectory?.didFor(agentExtension) ??
      this.cfg.outboundCallerIdNumber;

    const request: OriginateRequest = {
      agentChannel: `${this.cfg.agentChannelTech}/${agentExtension}`,
      context: this.cfg.relayContext,
      exten: customerE164,
      priority: this.cfg.relayPriority,
      // The CUSTOMER sees this. The agent sees agentCallerIdName via the
      // dialplan, set through the CRM_AGENT_CLID variable below.
      callerIdName: this.cfg.outboundCallerIdName,
      callerIdNumber: outboundCallerIdNumber,
      timeoutMs: this.cfg.originateTimeoutSeconds * 1000,
      channelVariables: {
        CRM_CALL_ID: callId,
        CRM_AGENT_CLID: this.cfg.agentCallerIdName,
        CRM_OUTBOUND_CLID: outboundCallerIdNumber,
        ...(input.crmReference ? { CRM_REFERENCE: input.crmReference } : {}),
      },
      actionId: callId,
    };

    logger.info('Placing relay call', {
      callId,
      agentExtension: agentExtensionMasked,
      customer: customerNumberMasked,
      context: request.context,
    });

    try {
      const result = await this.driver.originate(request);
      const status = result.accepted ? 'accepted' : 'failed';
      this.store.update(callId, {
        status,
        message: result.message,
        uniqueId: result.uniqueId,
        updatedAt: this.now().toISOString(),
      });
      if (!result.accepted) {
        logger.warn('Relay originate rejected by PBX', { callId, message: result.message });
      }
      return {
        callId,
        status,
        agentExtensionMasked,
        customerNumberMasked,
        message: result.message,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.store.update(callId, {
        status: 'failed',
        message,
        updatedAt: this.now().toISOString(),
      });
      logger.error('Relay originate threw', { callId, error: message });
      return {
        callId,
        status: 'failed',
        agentExtensionMasked,
        customerNumberMasked,
        message,
      };
    }
  }

  getCall(callId: string): RelayCallRecord | undefined {
    return this.store.get(callId);
  }
}
