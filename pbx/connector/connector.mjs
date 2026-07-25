#!/usr/bin/env node
// Airtel-PBX -> CRM connector.
//
// Logs into Asterisk AMI (Manager Interface) over a plain TCP socket and
// forwards call activity to the CRM's telephony webhooks:
//   - DialBegin / Newstate(Up)  -> POST /api/telephony/events   (screen-pop)
//   - Cdr (one per call, hangup) -> POST /api/telephony/cdr      (call record)
//
// Zero external dependencies: AMI is a simple line-based protocol (parsed with
// the built-in `net` module) and the webhooks are called with global `fetch`
// (Node 18+). Run this ON THE PBX BOX, next to Asterisk.
//
// Field mapping note: AMI event field names are stable for the standard
// from-internal / from-airtel dialplan shipped in pbx/asterisk/. If you rename
// contexts or channels, adjust `mapDirection` / `pickCustomer` below.

import net from "node:net";

// ── Config (from env) ───────────────────────────────────────────────────────
const cfg = {
  amiHost: process.env.AMI_HOST || "127.0.0.1",
  amiPort: Number(process.env.AMI_PORT || 5038),
  amiUser: process.env.AMI_USER || "connector",
  amiSecret: process.env.AMI_SECRET || "",
  crmBaseUrl: (process.env.CRM_BASE_URL || "").replace(/\/+$/, ""), // e.g. https://your-crm.example.com
  webhookSecret: process.env.TELEPHONY_WEBHOOK_SECRET || "",
  // Recordings are written by MixMonitor as <uniqueid>.wav; the CRM stores a URL
  // built from this base (e.g. https://recordings.internal/). Optional.
  recordingUrlBase: (process.env.RECORDING_URL_BASE || "").replace(/\/+$/, ""),
  // Name of the trunk endpoint/context, used to tell inbound from outbound.
  trunkName: process.env.TRUNK_NAME || "airtel",
};

function requireEnv() {
  const missing = [];
  if (!cfg.amiSecret) missing.push("AMI_SECRET");
  if (!cfg.crmBaseUrl) missing.push("CRM_BASE_URL");
  if (!cfg.webhookSecret) missing.push("TELEPHONY_WEBHOOK_SECRET");
  if (missing.length) {
    console.error(`[connector] missing env: ${missing.join(", ")}`);
    process.exit(1);
  }
}

const log = (...a) => console.log(new Date().toISOString(), "[connector]", ...a);

// ── CRM webhook posting ──────────────────────────────────────────────────────
async function postCrm(path, body) {
  try {
    const res = await fetch(`${cfg.crmBaseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telephony-secret": cfg.webhookSecret,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      log(`POST ${path} -> ${res.status} ${t.slice(0, 160)}`);
    }
  } catch (e) {
    log(`POST ${path} failed:`, e.message);
  }
}

// ── Field helpers ────────────────────────────────────────────────────────────
// Outbound calls originate in the from-internal context and Dial the trunk;
// inbound calls arrive on the trunk channel / from-airtel context.
function mapDirection(ev) {
  const ctx = (ev.Context || ev.DestContext || "").toLowerCase();
  const chan = (ev.Channel || "").toLowerCase();
  const dchan = (ev.DestChannel || ev.DestinationChannel || "").toLowerCase();
  const t = cfg.trunkName.toLowerCase();
  if (ctx.includes("from-airtel") || chan.includes(t)) return "inbound";
  if (ctx.includes("from-internal") || dchan.includes(t)) return "outbound";
  return "unknown";
}

// The "customer" is the external party. For outbound it's the dialled number
// (DestExten / Extension); for inbound it's the caller id number.
function pickCustomer(ev, direction) {
  if (direction === "inbound") return ev.CallerIDNum || ev.ConnectedLineNum || null;
  return ev.DestExten || ev.Exten || ev.Extension || ev.Destination || null;
}

// "PJSIP/1001-00000abc" -> "1001"; "SIP/1002-..." -> "1002".
function extenFromChannel(ch) {
  const m = /^[A-Za-z0-9]+\/([^-@/]+)/.exec(ch || "");
  return m ? m[1] : null;
}

function pickAgentExten(ev, direction) {
  // Outbound: the agent is the originating channel's caller id / exten.
  // Inbound: the agent is the extension being rung — parse it off the
  // destination channel (ring-group Dials target channels, not an exten).
  if (direction === "inbound")
    return extenFromChannel(ev.DestChannel || ev.DestinationChannel) || ev.DestExten || ev.Exten || null;
  return ev.CallerIDNum || extenFromChannel(ev.Channel) || ev.Exten || null;
}

// ── AMI event handling ───────────────────────────────────────────────────────
function onEvent(ev) {
  switch (ev.Event) {
    case "DialBegin": {
      const direction = mapDirection(ev);
      postCrm("/api/telephony/events", {
        type: "ringing",
        providerCallId: ev.Linkedid || ev.Uniqueid || "",
        direction,
        agentExten: pickAgentExten(ev, direction),
        customerNumber: pickCustomer(ev, direction),
        at: new Date().toISOString(),
        raw: ev,
      });
      break;
    }
    case "Newstate": {
      if ((ev.ChannelStateDesc || "") !== "Up") break;
      const direction = mapDirection(ev);
      postCrm("/api/telephony/events", {
        type: "answered",
        providerCallId: ev.Linkedid || ev.Uniqueid || "",
        direction,
        agentExten: pickAgentExten(ev, direction),
        customerNumber: pickCustomer(ev, direction),
        at: new Date().toISOString(),
        raw: ev,
      });
      break;
    }
    case "Cdr": {
      // Emitted once per call at hangup (requires cdr_manager enabled).
      const direction = mapDirection(ev);
      const uid = ev.UniqueID || ev.Uniqueid || "";
      postCrm("/api/telephony/cdr", {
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
        recordingUrl: cfg.recordingUrlBase && uid ? `${cfg.recordingUrlBase}/${uid}.wav` : null,
        // CDR(userfield) carries the CRM lead id set by the originate call.
        leadId: ev.UserField && /^\d+$/.test(ev.UserField) ? ev.UserField : null,
        raw: ev,
      });
      break;
    }
    default:
      break;
  }
}

// ── AMI connection + framing ─────────────────────────────────────────────────
// AMI packets are CRLF-delimited "Key: Value" lines, packets separated by a
// blank line (\r\n\r\n).
function connect() {
  const sock = net.createConnection({ host: cfg.amiHost, port: cfg.amiPort });
  let buf = "";
  let loggedIn = false;

  sock.setEncoding("utf8");

  sock.on("connect", () => {
    log(`connected to AMI ${cfg.amiHost}:${cfg.amiPort}`);
    sock.write(
      `Action: Login\r\nUsername: ${cfg.amiUser}\r\nSecret: ${cfg.amiSecret}\r\nEvents: call,cdr\r\n\r\n`
    );
  });

  sock.on("data", (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\r\n\r\n")) !== -1) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 4);
      const pkt = {};
      for (const line of raw.split("\r\n")) {
        const c = line.indexOf(":");
        if (c === -1) continue;
        pkt[line.slice(0, c).trim()] = line.slice(c + 1).trim();
      }
      if (!loggedIn) {
        if (pkt.Response === "Success" && /authentication/i.test(pkt.Message || "")) {
          loggedIn = true;
          log("AMI login OK — forwarding events to", cfg.crmBaseUrl);
        } else if (pkt.Response === "Error") {
          log("AMI login FAILED:", pkt.Message);
          sock.destroy();
        }
        continue;
      }
      if (pkt.Event) {
        try {
          onEvent(pkt);
        } catch (e) {
          log("event handler error:", e.message);
        }
      }
    }
  });

  const reconnect = (why) => {
    log(`AMI disconnected (${why}); reconnecting in 5s`);
    setTimeout(connect, 5000);
  };
  sock.on("error", (e) => log("socket error:", e.message));
  sock.on("close", () => reconnect("close"));
}

requireEnv();
log("starting Airtel-PBX -> CRM connector");
connect();
