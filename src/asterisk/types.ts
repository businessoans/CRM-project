/**
 * Types shared by every Asterisk driver.
 *
 * A "driver" is the thing that actually talks to the PBX. There are two:
 *   - RealAmiDriver  — speaks the Asterisk Manager Interface to FreePBX.
 *   - MockAmiDriver  — simulates the PBX so the relay runs and tests pass
 *                      without a live switch.
 *
 * The relay service only ever depends on the AsteriskDriver interface, so the
 * two are interchangeable.
 */

/**
 * A fully-resolved request to originate the first (agent) leg of a relay call.
 *
 * The relay service builds this; the driver translates it into an AMI
 * `Originate` action (or simulates one). Number masking has already been
 * decided by the time we get here:
 *   - `agentChannel` reaches the agent's device.
 *   - `callerIdName` / `callerIdNumber` is what the CUSTOMER sees (Airtel DID).
 *   - the customer number lives ONLY in `channelVariables` / `exten`, so it is
 *     never surfaced to the agent's handset.
 */
export interface OriginateRequest {
  /** Channel that rings the agent, e.g. "PJSIP/1001". */
  agentChannel: string;
  /** Dialplan context that dials the customer and bridges the legs. */
  context: string;
  /** Extension within the context — the (normalised) customer number. */
  exten: string;
  /** Priority to start at. */
  priority: number;
  /** Caller-ID name presented to the customer. */
  callerIdName: string;
  /** Caller-ID number presented to the customer (the Airtel DID). */
  callerIdNumber: string;
  /** Ring timeout in milliseconds before the originate is abandoned. */
  timeoutMs: number;
  /** Channel variables set on the outbound channel (e.g. CRM_CALL_ID). */
  channelVariables: Record<string, string>;
  /** Correlation id so async AMI events can be tied back to this request. */
  actionId: string;
}

export interface OriginateResult {
  /** The ActionID echoed back — matches OriginateRequest.actionId. */
  actionId: string;
  /** Whether the PBX accepted the originate request. */
  accepted: boolean;
  /** Human-readable status/response message from the PBX. */
  message: string;
  /** Channel unique id, when the driver can supply one. */
  uniqueId?: string;
}

export interface AsteriskDriver {
  /** Establish the connection / prepare the driver. Idempotent. */
  connect(): Promise<void>;
  /** Whether the driver currently believes it can place calls. */
  isConnected(): boolean;
  /** Place the agent leg of a relay call. */
  originate(request: OriginateRequest): Promise<OriginateResult>;
  /** Tear down cleanly. Idempotent. */
  close(): Promise<void>;
}
