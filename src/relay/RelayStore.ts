/**
 * In-memory record of relay calls placed in this process.
 *
 * This is deliberately simple — a Map with a bounded size — because the first
 * cut has no database. It exists so the CRM can poll `GET /api/calls/:id` for
 * the last known state of a click-to-call, and so support can correlate a call
 * id to a masked pair of numbers without ever storing the raw customer line.
 *
 * Swap this for a durable store (Postgres/Redis) when the CRM needs history
 * across restarts; `QueueRelayService` only depends on the shape below.
 */

export type RelayCallStatus = 'originating' | 'accepted' | 'failed';

export interface RelayCallRecord {
  callId: string;
  status: RelayCallStatus;
  /** Masked, log-safe renderings — never the raw numbers. */
  agentExtensionMasked: string;
  customerNumberMasked: string;
  createdAt: string;
  updatedAt: string;
  message?: string;
  uniqueId?: string;
}

export interface RelayStore {
  create(record: RelayCallRecord): void;
  update(callId: string, patch: Partial<RelayCallRecord>): RelayCallRecord | undefined;
  get(callId: string): RelayCallRecord | undefined;
}

export class InMemoryRelayStore implements RelayStore {
  private readonly map = new Map<string, RelayCallRecord>();

  constructor(private readonly maxEntries = 5000) {}

  create(record: RelayCallRecord): void {
    // Bound memory: evict oldest insertion when over capacity.
    if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(record.callId, record);
  }

  update(callId: string, patch: Partial<RelayCallRecord>): RelayCallRecord | undefined {
    const existing = this.map.get(callId);
    if (!existing) return undefined;
    const next = { ...existing, ...patch, callId, updatedAt: patch.updatedAt ?? existing.updatedAt };
    this.map.set(callId, next);
    return next;
  }

  get(callId: string): RelayCallRecord | undefined {
    return this.map.get(callId);
  }
}
