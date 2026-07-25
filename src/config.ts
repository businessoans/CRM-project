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

export interface RelayConfig {
  /** Channel tech used to reach the agent device, e.g. "PJSIP" or "SIP". */
  agentChannelTech: string;
  /** Dialplan context that dials the customer and bridges the two legs. */
  relayContext: string;
  /** Priority to enter the relay context at. */
  relayPriority: number;
  /** Number presented to the CUSTOMER (the Airtel trunk DID/CLI). */
  outboundCallerIdNumber: string;
  /** Name presented to the customer. */
  outboundCallerIdName: string;
  /** Caller-ID name shown on the AGENT handset (never the customer number). */
  agentCallerIdName: string;
  /** Seconds to ring the agent before abandoning the originate. */
  originateTimeoutSeconds: number;
  /** Country code prepended to bare national numbers. */
  defaultCountryCode: string;
}

export interface AppConfig {
  port: number;
  driver: DriverKind;
  ami: AmiConfig;
  relay: RelayConfig;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // Bind env for the helpers above without threading it through each call.
  process.env = env;

  const driverRaw = str('ASTERISK_DRIVER', 'mock').toLowerCase();
  if (driverRaw !== 'ami' && driverRaw !== 'mock') {
    throw new Error(`ASTERISK_DRIVER must be "ami" or "mock", got "${driverRaw}"`);
  }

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
    },
  };
}
