import type { AppConfig } from '../config';
import { MockAmiDriver } from './MockAmiDriver';
import { RealAmiDriver } from './RealAmiDriver';
import type { AsteriskDriver } from './types';

/** Pick the driver implementation named by config (`ami` or `mock`). */
export function createDriver(cfg: AppConfig): AsteriskDriver {
  switch (cfg.driver) {
    case 'ami':
      return new RealAmiDriver(cfg.ami);
    case 'mock':
      return new MockAmiDriver();
    default: {
      // Exhaustiveness guard — DriverKind is a closed union.
      const never: never = cfg.driver;
      throw new Error(`Unknown ASTERISK_DRIVER: ${String(never)}`);
    }
  }
}
