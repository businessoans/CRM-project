import type { DidRange } from '../config';

/**
 * Maps an agent's extension to the outbound DID (caller-ID number) that the
 * CUSTOMER should see when that agent calls.
 *
 * Why per-agent: presenting each agent their own DID from the carrier range
 * (e.g. 1140000000–1140000099) means CDRs and any customer call-backs resolve
 * to the right agent, instead of everyone sharing the pilot number.
 */
export class AgentDirectory {
  constructor(
    private readonly map: Record<string, string>,
    private readonly range?: DidRange,
  ) {}

  /** The DID for an agent, or undefined if they have no mapping. */
  didFor(agentExtension: string): string | undefined {
    return this.map[agentExtension];
  }

  /**
   * Mapped DIDs that fall outside the configured carrier range. The carrier
   * will reject a caller-ID it did not allocate to us, so surfacing these at
   * startup catches typos before they cause failed calls.
   */
  outOfRangeEntries(): Array<{ agentExtension: string; did: string }> {
    if (!this.range) return [];
    const start = digitsOnly(this.range.start);
    const end = digitsOnly(this.range.end);
    if (start === '' || end === '') return [];

    const width = start.length;
    const lo = BigInt(start);
    const hi = BigInt(end);

    const bad: Array<{ agentExtension: string; did: string }> = [];
    for (const [agentExtension, did] of Object.entries(this.map)) {
      const tail = digitsOnly(did).slice(-width);
      if (tail.length < width) {
        bad.push({ agentExtension, did });
        continue;
      }
      const value = BigInt(tail);
      if (value < lo || value > hi) {
        bad.push({ agentExtension, did });
      }
    }
    return bad;
  }
}

function digitsOnly(s: string): string {
  return s.replace(/\D/g, '');
}
