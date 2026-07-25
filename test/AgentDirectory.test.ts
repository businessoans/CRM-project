import { describe, expect, it } from 'vitest';

import { AgentDirectory } from '../src/relay/AgentDirectory';

describe('AgentDirectory', () => {
  it('returns the mapped DID for an agent', () => {
    const dir = new AgentDirectory({ '1001': '+911140000000', '1002': '+911140000001' });
    expect(dir.didFor('1001')).toBe('+911140000000');
    expect(dir.didFor('1002')).toBe('+911140000001');
  });

  it('returns undefined for an unmapped agent', () => {
    const dir = new AgentDirectory({ '1001': '+911140000000' });
    expect(dir.didFor('9999')).toBeUndefined();
  });

  it('reports no out-of-range entries when no range is configured', () => {
    const dir = new AgentDirectory({ '1001': '+911149999999' });
    expect(dir.outOfRangeEntries()).toEqual([]);
  });

  it('flags DIDs outside the carrier range (ignoring +91 country code)', () => {
    const dir = new AgentDirectory(
      {
        good: '+911140000000', // tail 1140000000 — in range
        alsoGood: '+911140000099', // tail 1140000099 — top of range
        tooHigh: '+911140000100', // tail 1140000100 — just above
        wrongSeries: '+911149999999', // clearly outside
      },
      { start: '1140000000', end: '1140000099' },
    );

    const bad = dir.outOfRangeEntries().map((e) => e.agentExtension).sort();
    expect(bad).toEqual(['tooHigh', 'wrongSeries']);
  });
});
