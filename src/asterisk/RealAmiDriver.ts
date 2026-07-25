import Manager from 'asterisk-manager';

import type { AmiConfig } from '../config';
import { logger } from '../logger';
import type { AsteriskDriver, OriginateRequest, OriginateResult } from './types';

/**
 * Talks to a real FreePBX/Asterisk box over the Manager Interface (AMI).
 *
 * The privacy guarantee is enforced by *what* we send, not by AMI itself:
 *   - We ring the agent via `Channel` (their device) with a generic CallerID
 *     name, so the agent's phone shows a label, not the lead's number.
 *   - The customer's number lives only in `Exten` + channel variables and is
 *     dialled by the dialplan context, presenting the Airtel DID as CLID — so
 *     the customer sees the company line, not the agent's extension.
 */
export class RealAmiDriver implements AsteriskDriver {
  private ami: ReturnType<typeof createManager> | null = null;
  private connected = false;

  constructor(private readonly cfg: AmiConfig) {}

  async connect(): Promise<void> {
    if (this.ami) return;

    const ami = createManager(this.cfg);
    this.ami = ami;

    ami.on('connect', () => {
      this.connected = true;
      logger.info('AMI connected', { host: this.cfg.host, port: this.cfg.port });
    });
    ami.on('disconnect', () => {
      this.connected = false;
      logger.warn('AMI disconnected', { host: this.cfg.host });
    });
    ami.on('error', (err: unknown) => {
      this.connected = false;
      logger.error('AMI error', { error: String(err) });
    });

    if (this.cfg.reconnect) {
      ami.keepConnected();
    }

    // asterisk-manager connects eagerly in its constructor and emits
    // 'connect'/'error' asynchronously; mark optimistic and let events correct.
    this.connected = true;
  }

  isConnected(): boolean {
    return this.connected;
  }

  originate(request: OriginateRequest): Promise<OriginateResult> {
    const ami = this.ami;
    if (!ami) {
      return Promise.reject(new Error('AMI driver not connected; call connect() first'));
    }

    // Build "Variable: key=value" entries. asterisk-manager accepts an array
    // for repeated AMI fields.
    const variables = Object.entries(request.channelVariables).map(
      ([k, v]) => `${k}=${v}`,
    );

    const action = {
      action: 'Originate',
      channel: request.agentChannel,
      context: request.context,
      exten: request.exten,
      priority: request.priority,
      callerid: `"${request.callerIdName}" <${request.callerIdNumber}>`,
      timeout: request.timeoutMs,
      async: true,
      actionid: request.actionId,
      variable: variables,
    };

    return new Promise<OriginateResult>((resolve, reject) => {
      ami.action(action, (err, res) => {
        if (err) {
          reject(err);
          return;
        }
        const accepted = (res.response ?? '').toLowerCase() === 'success';
        resolve({
          actionId: request.actionId,
          accepted,
          message: res.message ?? res.response ?? '',
          uniqueId: res.uniqueid,
        });
      });
    });
  }

  async close(): Promise<void> {
    if (!this.ami) return;
    try {
      this.ami.disconnect();
    } finally {
      this.ami = null;
      this.connected = false;
    }
  }
}

function createManager(cfg: AmiConfig) {
  // events=true so keepConnected() and event listeners work.
  return new Manager(cfg.port, cfg.host, cfg.username, cfg.password, true);
}
