import { logger } from '../logger';
import type { AsteriskDriver, OriginateRequest, OriginateResult } from './types';

/**
 * Simulates a PBX so the relay runs end-to-end without a live FreePBX box.
 *
 * It records every originate it receives (see `calls`) so tests — and manual
 * pokes against a dev server — can assert on exactly what would have been sent
 * to Asterisk, including that the customer's number never appears in any field
 * the agent's handset would render.
 */
export class MockAmiDriver implements AsteriskDriver {
  readonly calls: OriginateRequest[] = [];
  private connected = false;
  private seq = 0;

  /** Optional hook to force failures in tests. */
  constructor(
    private readonly opts: { failNext?: boolean; failMessage?: string } = {},
  ) {}

  async connect(): Promise<void> {
    this.connected = true;
    logger.info('Mock AMI driver connected');
  }

  isConnected(): boolean {
    return this.connected;
  }

  async originate(request: OriginateRequest): Promise<OriginateResult> {
    if (!this.connected) {
      throw new Error('Mock AMI driver not connected; call connect() first');
    }
    this.calls.push(request);

    if (this.opts.failNext) {
      this.opts.failNext = false;
      return {
        actionId: request.actionId,
        accepted: false,
        message: this.opts.failMessage ?? 'Simulated originate failure',
      };
    }

    this.seq += 1;
    logger.info('Mock originate accepted', {
      actionId: request.actionId,
      agentChannel: request.agentChannel,
      context: request.context,
    });
    return {
      actionId: request.actionId,
      accepted: true,
      message: 'Originate successfully queued (mock)',
      uniqueId: `mock-${this.seq}`,
    };
  }

  async close(): Promise<void> {
    this.connected = false;
  }
}
