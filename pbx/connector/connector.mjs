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
// Pure parsing/mapping logic lives in ./events.mjs and is unit-tested.

import net from "node:net";

import {
  backoffDelay,
  buildCdr,
  buildStateEvent,
  isLoginSuccess,
  parseFrames,
} from "./events.mjs";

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
  // Webhook delivery retries before an event is dropped (with backoff).
  webhookMaxAttempts: Number(process.env.WEBHOOK_MAX_ATTEMPTS || 4),
  heartbeatMs: Number(process.env.HEARTBEAT_MS || 60000),
};

function validateConfig() {
  const errors = [];
  if (!cfg.amiSecret) errors.push("AMI_SECRET is required");
  if (!cfg.crmBaseUrl) errors.push("CRM_BASE_URL is required");
  else if (!/^https?:\/\//.test(cfg.crmBaseUrl))
    errors.push("CRM_BASE_URL must start with http:// or https://");
  if (!cfg.webhookSecret) errors.push("TELEPHONY_WEBHOOK_SECRET is required");
  if (!Number.isInteger(cfg.amiPort) || cfg.amiPort <= 0)
    errors.push(`AMI_PORT must be a positive integer (got "${process.env.AMI_PORT}")`);
  if (errors.length) {
    for (const e of errors) console.error(`[connector] config error: ${e}`);
    process.exit(1);
  }
}

const log = (...a) => console.log(new Date().toISOString(), "[connector]", ...a);

const stats = { forwarded: 0, failed: 0, retried: 0 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── CRM webhook posting (with bounded retry + backoff) ───────────────────────
// A transient CRM/network blip must not silently drop a call event, so we retry
// with exponential backoff. 4xx (other than 429) won't succeed on retry, so we
// give up immediately on those.
async function postCrm(path, body) {
  const url = `${cfg.crmBaseUrl}${path}`;
  for (let attempt = 0; attempt < cfg.webhookMaxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telephony-secret": cfg.webhookSecret,
        },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        stats.forwarded++;
        return true;
      }
      const retriable = res.status === 429 || res.status >= 500;
      const t = await res.text().catch(() => "");
      log(`POST ${path} -> ${res.status} ${t.slice(0, 160)}${retriable ? " (will retry)" : ""}`);
      if (!retriable) break; // 4xx: config/auth problem — retrying won't help
    } catch (e) {
      log(`POST ${path} attempt ${attempt + 1} failed: ${e.message}`);
    }
    if (attempt < cfg.webhookMaxAttempts - 1) {
      stats.retried++;
      await sleep(backoffDelay(attempt, { baseMs: 500, capMs: 10000 }));
    }
  }
  stats.failed++;
  log(`POST ${path} gave up after ${cfg.webhookMaxAttempts} attempts`);
  return false;
}

// ── AMI event handling ───────────────────────────────────────────────────────
function onEvent(ev) {
  const opts = { trunkName: cfg.trunkName, recordingUrlBase: cfg.recordingUrlBase };
  switch (ev.Event) {
    case "DialBegin":
      // fire-and-forget: postCrm handles its own retries/logging
      void postCrm(
        "/api/telephony/events",
        buildStateEvent("ringing", ev, { ...opts, at: new Date().toISOString() }),
      );
      break;
    case "Newstate":
      if ((ev.ChannelStateDesc || "") !== "Up") break;
      void postCrm(
        "/api/telephony/events",
        buildStateEvent("answered", ev, { ...opts, at: new Date().toISOString() }),
      );
      break;
    case "Cdr":
      // Emitted once per call at hangup (requires cdr_manager enabled).
      void postCrm("/api/telephony/cdr", buildCdr(ev, opts));
      break;
    default:
      break;
  }
}

// ── AMI connection + reconnect ────────────────────────────────────────────────
let reconnectAttempt = 0;
let heartbeat = null;

function connect() {
  const sock = net.createConnection({ host: cfg.amiHost, port: cfg.amiPort });
  let buf = "";
  let loggedIn = false;

  sock.setEncoding("utf8");

  sock.on("connect", () => {
    log(`connected to AMI ${cfg.amiHost}:${cfg.amiPort}`);
    sock.write(
      `Action: Login\r\nUsername: ${cfg.amiUser}\r\nSecret: ${cfg.amiSecret}\r\nEvents: call,cdr\r\n\r\n`,
    );
  });

  sock.on("data", (chunk) => {
    buf += chunk;
    const { packets, rest } = parseFrames(buf);
    buf = rest;
    for (const pkt of packets) {
      if (!loggedIn) {
        if (isLoginSuccess(pkt)) {
          loggedIn = true;
          reconnectAttempt = 0; // reset backoff on a healthy login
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
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    const delay = backoffDelay(reconnectAttempt++, { baseMs: 1000, capMs: 30000 });
    log(`AMI disconnected (${why}); reconnecting in ${Math.round(delay / 1000)}s`);
    setTimeout(connect, delay);
  };

  sock.once("close", () => reconnect("close"));
  sock.on("error", (e) => log("socket error:", e.message));

  // Periodic liveness line so operators can see the connector is healthy.
  if (cfg.heartbeatMs > 0) {
    heartbeat = setInterval(() => {
      log(`heartbeat forwarded=${stats.forwarded} retried=${stats.retried} failed=${stats.failed}`);
    }, cfg.heartbeatMs);
    heartbeat.unref?.();
  }
}

validateConfig();
log("starting Airtel-PBX -> CRM connector");
connect();
