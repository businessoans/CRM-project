// Pure helpers for the AMI -> CRM connector: AMI frame parsing and the mapping
// from AMI events to CRM webhook payloads. Kept side-effect-free and dependency
// free so they can be unit-tested with `node --test` (see events.test.mjs).

// ── AMI framing ──────────────────────────────────────────────────────────────
// AMI packets are CRLF-delimited "Key: Value" lines; packets are separated by a
// blank line (\r\n\r\n). parseFrames pulls every COMPLETE packet out of the
// running buffer and returns { packets, rest } where `rest` is the leftover
// partial packet to carry forward.
export function parseFrames(buffer) {
  const packets = [];
  let rest = buffer;
  let idx;
  while ((idx = rest.indexOf("\r\n\r\n")) !== -1) {
    const rawPkt = rest.slice(0, idx);
    rest = rest.slice(idx + 4);
    packets.push(parsePacket(rawPkt));
  }
  return { packets, rest };
}

export function parsePacket(raw) {
  const pkt = {};
  for (const line of raw.split("\r\n")) {
    const c = line.indexOf(":");
    if (c === -1) continue;
    pkt[line.slice(0, c).trim()] = line.slice(c + 1).trim();
  }
  return pkt;
}

// Is this login-response packet a successful AMI auth?
export function isLoginSuccess(pkt) {
  return pkt.Response === "Success" && /authentication/i.test(pkt.Message || "");
}

// ── Field helpers ────────────────────────────────────────────────────────────
// Outbound calls originate in from-internal and Dial the trunk; inbound calls
// arrive on the trunk channel / from-airtel context.
export function mapDirection(ev, trunkName = "airtel") {
  const ctx = (ev.Context || ev.DestContext || "").toLowerCase();
  const chan = (ev.Channel || "").toLowerCase();
  const dchan = (ev.DestChannel || ev.DestinationChannel || "").toLowerCase();
  const t = trunkName.toLowerCase();
  if (ctx.includes("from-airtel") || chan.includes(t)) return "inbound";
  if (ctx.includes("from-internal") || dchan.includes(t)) return "outbound";
  return "unknown";
}

// The "customer" is the external party. Outbound: dialled number; inbound:
// caller-id number.
export function pickCustomer(ev, direction) {
  if (direction === "inbound") return ev.CallerIDNum || ev.ConnectedLineNum || null;
  return ev.DestExten || ev.Exten || ev.Extension || ev.Destination || null;
}

// "PJSIP/1001-00000abc" -> "1001"; "SIP/1002-..." -> "1002".
export function extenFromChannel(ch) {
  const m = /^[A-Za-z0-9]+\/([^-@/]+)/.exec(ch || "");
  return m ? m[1] : null;
}

export function pickAgentExten(ev, direction) {
  // Inbound: the agent is the extension being rung — parse it off the
  // destination channel (ring-group Dials target channels, not an exten).
  if (direction === "inbound")
    return (
      extenFromChannel(ev.DestChannel || ev.DestinationChannel) || ev.DestExten || ev.Exten || null
    );
  // Outbound: the agent is the originating channel's caller id / exten.
  return ev.CallerIDNum || extenFromChannel(ev.Channel) || ev.Exten || null;
}

// ── Event -> webhook payload builders ────────────────────────────────────────
// `at` is injected so callers control the clock (and tests stay deterministic).

export function buildStateEvent(type, ev, { trunkName, at } = {}) {
  const direction = mapDirection(ev, trunkName);
  return {
    type, // "ringing" | "answered"
    providerCallId: ev.Linkedid || ev.Uniqueid || "",
    direction,
    agentExten: pickAgentExten(ev, direction),
    customerNumber: pickCustomer(ev, direction),
    at,
    raw: ev,
  };
}

export function buildCdr(ev, { trunkName, recordingUrlBase } = {}) {
  const direction = mapDirection(ev, trunkName);
  const uid = ev.UniqueID || ev.Uniqueid || "";
  return {
    providerCallId: uid,
    direction,
    agentId: ev.AccountCode || null,
    agentExten:
      direction === "inbound"
        ? extenFromChannel(ev.DestinationChannel) || ev.Destination
        : ev.Source,
    fromNumber: ev.Source || null,
    toNumber: ev.Destination || null,
    customerNumber: direction === "inbound" ? ev.Source : ev.Destination,
    startedAt: ev.StartTime || null,
    answeredAt: ev.AnswerTime || null,
    endedAt: ev.EndTime || null,
    durationSec: ev.Duration || null,
    talkSec: ev.BillableSeconds || null,
    disposition: ev.Disposition || null,
    recordingUrl: recordingUrlBase && uid ? `${recordingUrlBase}/${uid}.wav` : null,
    // CDR(userfield) carries the CRM lead id set by the originate call.
    leadId: ev.UserField && /^\d+$/.test(ev.UserField) ? ev.UserField : null,
    raw: ev,
  };
}

// Compute the next reconnect/retry delay with exponential backoff + jitter,
// capped. Deterministic when `rand` is supplied (tests pass rand=0).
export function backoffDelay(attempt, { baseMs = 1000, capMs = 30000, rand = Math.random } = {}) {
  const exp = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt));
  const jitter = exp * 0.2 * rand();
  return Math.round(exp - exp * 0.1 + jitter); // ±10% jitter around exp
}
