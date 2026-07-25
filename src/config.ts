/**
 * Central configuration, loaded once from the environment.
 *
 * Everything the queue relay needs to place a privacy-preserving call is
 * resolved here so the rest of the code never reads `process.env` directly.
 */

export type DriverKind = 'ami' | 'mock';

export interface AmiConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  reconnect: boolean;
}

/** An inclusive range of DIDs allocated to us by the carrier. */
export interface DidRange {
  start: string;
  end: string;
}

export interface RelayConfig {
  /** Channel tech used to reach the agent device, e.g. "PJSIP" or "SIP". */
  agentChannelTech: string;
  /** Dialplan context that dials the customer and bridges the two legs. */
  relayContext: string;
  /** Priority to enter the relay context at. */
  relayPriority: number;
  /**
   * Fallback number presented to the CUSTOMER (the carrier pilot DID) when an
   * agent has no per-agent DID mapping.
   */
  outboundCallerIdNumber: string;
  /** Name presented to the customer. */
  outboundCallerIdName: string;
  /** Caller-ID name shown on the AGENT handset (never the customer number). */
  agentCallerIdName: string;
  /** Seconds to ring the agent before abandoning the originate. */
  originateTimeoutSeconds: number;
  /** Country code prepended to bare national numbers. */
  defaultCountryCode: string;
  /** Per-agent outbound DID: agent extension -> caller-ID number. */
  agentDidMap: Record<string, string>;
  /** Optional carrier DID range, used only to warn about bad mappings. */
  didRange?: DidRange;
}

export interface AuthConfig {
  /** Accepted API keys. Empty means auth is disabled (dev/mock only). */
  apiKeys: string[];
}

export interface AppConfig {
  port: number;
  driver: DriverKind;
  ami: AmiConfig;
  relay: RelayConfig;
  auth: AuthConfig;
}

function str(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) {
    throw new Error(`Environment variable ${name} must be an integer, got "${raw}"`);
  }
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

/** Parse a comma-separated env var into a trimmed, non-empty string list. */
function csv(name: string): string[] {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Parse a JSON object of string->string from an env var. */
function jsonStringMap(name: string): Record<string, string> {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Environment variable ${name} must be valid JSON: ${String(err)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Environment variable ${name} must be a JSON object`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v !== 'string') {
      throw new Error(`Environment variable ${name} must map strings to strings (key "${k}")`);
    }
    out[k] = v;
  }
  return out;
}

function optionalStr(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === '' ? undefined : v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // Bind env for the helpers above without threading it through each call.
  process.env = env;

  const driverRaw = str('ASTERISK_DRIVER', 'mock').toLowerCase();
  if (driverRaw !== 'ami' && driverRaw !== 'mock') {
    throw new Error(`ASTERISK_DRIVER must be "ami" or "mock", got "${driverRaw}"`);
  }

  const didRangeStart = optionalStr('DID_RANGE_START');
  const didRangeEnd = optionalStr('DID_RANGE_END');
  const didRange =
    didRangeStart && didRangeEnd ? { start: didRangeStart, end: didRangeEnd } : undefined;

  return {
    port: int('PORT', 3000),
    driver: driverRaw,
    ami: {
      host: str('AMI_HOST', '127.0.0.1'),
      port: int('AMI_PORT', 5038),
      username: str('AMI_USERNAME', 'crm-relay'),
      password: str('AMI_PASSWORD', ''),
      reconnect: bool('AMI_RECONNECT', true),
    },
    relay: {
      agentChannelTech: str('AGENT_CHANNEL_TECH', 'PJSIP'),
      relayContext: str('RELAY_CONTEXT', 'crm-queue-relay'),
      relayPriority: int('RELAY_PRIORITY', 1),
      outboundCallerIdNumber: str('OUTBOUND_CALLERID_NUMBER', ''),
      outboundCallerIdName: str('OUTBOUND_CALLERID_NAME', 'CRM'),
      agentCallerIdName: str('AGENT_CALLERID_NAME', 'CRM Lead Call'),
      originateTimeoutSeconds: int('ORIGINATE_TIMEOUT_SECONDS', 30),
      defaultCountryCode: str('DEFAULT_COUNTRY_CODE', '+91'),
      agentDidMap: jsonStringMap('AGENT_DID_MAP'),
      didRange,
    },
    auth: {
      apiKeys: csv('API_KEYS'),
    },
  };
}
