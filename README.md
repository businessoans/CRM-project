# Airtel PBX ↔ CRM telephony integration

On-premise Asterisk configuration and a lightweight connector that wire an
**Airtel SIP trunk** into the CRM's telephony features — click-to-call,
screen-pop, call records (CDR), and optional call recording/QA.

Click-to-call is driven by the CRM backend over **Asterisk ARI**; this repo
holds the **PBX side** of that integration:

```
                 ┌─────────────────── on the PBX box ───────────────────┐
   CRM backend ──ARI (originate)──▶  Asterisk  ◀──SIP/RTP──▶  Airtel trunk
        ▲                              │  AMI events (call/CDR)
        │  webhooks (screen-pop, CDR)  ▼
        └──────────────────────  connector.mjs
```

- The **CRM** originates calls by calling Asterisk's ARI (`POST /channels`) and
  receives call activity back on its `/api/telephony/*` webhooks.
- The **connector** logs into Asterisk's AMI, turns `DialBegin` / `Newstate` /
  `Cdr` events into those webhook calls, and delivers them reliably.
- The **Asterisk config** defines the Airtel trunk, agent extensions, dialplan
  (with call recording via `MixMonitor`), ARI, and AMI.

## Repository layout

```
pbx/
  RUNBOOK.md                     full stand-up guide (host → config → verify)
  GO-LIVE.md                     day-1 guide: softphone, trunk debug, ARI ingress
  fill-config.mjs                fill templates from your secrets (local, gitignored)
  fill.env.example               inputs for fill-config.mjs
  asterisk/                      /etc/asterisk/ templates (fill placeholders)
    pjsip.conf                   Airtel trunk + per-agent extensions
    extensions.conf              dialplan (outbound CLI, recording, inbound)
    manager.conf                 AMI user for the connector
    ari.conf                     ARI REST user for CRM click-to-call
    rtp.conf                     RTP media port range
  connector/                     AMI → CRM webhook connector (Node 18+, zero deps)
    connector.mjs                socket, login, reconnect, delivery
    events.mjs                   pure AMI parsing + event→payload mapping
    events.test.mjs              unit tests (node --test)
    package.json                 start / test scripts
    .env.example                 runtime config template
    airtel-crm-connector.service systemd unit
```

> **Every file under `pbx/` is a template.** Real passwords and IPs are
> `<<PLACEHOLDER>>`s and must be filled only in the deployed copies (under
> `/etc/asterisk/` and `/opt/airtel-crm-connector/.env`, all `chmod 600`).
> Never commit filled secrets — `.gitignore` blocks `pbx/connector/.env`.

## Quick start

Full deployment steps are in [`pbx/RUNBOOK.md`](pbx/RUNBOOK.md). In short:

1. Stand up Asterisk 18+ on a host that sits on the Airtel circuit, copy
   `pbx/asterisk/*` to `/etc/asterisk/`, and fill the placeholders.
2. Deploy the connector:
   ```bash
   cd pbx/connector
   cp .env.example .env      # fill AMI_SECRET, CRM_BASE_URL, TELEPHONY_WEBHOOK_SECRET
   npm test                  # runs the unit tests (zero dependencies)
   node --env-file=.env connector.mjs
   ```
   In production, run it via the provided systemd unit.
3. Set the CRM-side ARI env vars and expose ARI to the CRM backend
   (see RUNBOOK §4 — note the private-IP reachability caveat).

## The connector

Zero-dependency Node service (uses only `node:net` + global `fetch`). Design
points worth knowing:

- **Reliable delivery** — webhook posts retry with exponential backoff; a
  transient CRM/network blip doesn't drop a call event. Non-retriable `4xx`
  (auth/config) fail fast instead of spinning.
- **Resilient connection** — AMI reconnects with capped backoff + jitter; the
  backoff resets on a healthy login. A periodic heartbeat line reports
  forwarded/retried/failed counts.
- **Fail-closed config** — missing/malformed `AMI_SECRET`, `CRM_BASE_URL`, or
  `TELEPHONY_WEBHOOK_SECRET` aborts startup with a clear message.
- **Testable core** — all AMI parsing and event→payload mapping lives in
  `events.mjs` and is covered by `events.test.mjs` (`npm test`).

### Webhook payloads

`POST /api/telephony/events` (screen-pop), authenticated with the
`x-telephony-secret` header:

```json
{ "type": "ringing", "providerCallId": "…", "direction": "outbound",
  "agentExten": "1001", "customerNumber": "9199…", "at": "…" }
```

`POST /api/telephony/cdr` (one per call at hangup) carries direction, agent,
from/to numbers, timing, disposition, `recordingUrl`, and the CRM `leadId`
(from `CDR(userfield)`).

## Security notes

- Rotate a secret in **all** the places it appears at once (PBX config +
  connector `.env` + CRM env), then restart the connector and reload Asterisk.
- Firewall AMI (5038) to localhost, ARI (8089) to the CRM egress only, and
  SIP/RTP toward the Airtel SBC/media IPs only.
