# CRM Queue Relay

A small Node.js/TypeScript service that gives CRM agents **click-to-call** over
a FreePBX/Asterisk PBX and an Airtel SIP trunk — **without ever exposing either
party's raw phone number to the other.**

When an agent clicks "Call" on a lead:

1. The CRM `POST`s the agent's extension and the customer's number to this
   service.
2. The service asks Asterisk to ring the **agent's** device first, showing a
   generic caller-ID label (e.g. `CRM Lead Call`) — **not** the customer's
   number.
3. When the agent answers, a dialplan context dials the **customer** over the
   Airtel trunk, presenting the company DID — **not** the agent's extension.
4. The two legs are bridged. Neither side ever saw the other's real number.

The raw customer number is never written to the store, the logs, or any HTTP
response — only masked renderings such as `+9198****3210` leave the service.

## Why a relay?

Handing the customer number to the browser (a `tel:` link or WebRTC dial) leaks
it to the agent, and dialling the agent's SIP peer directly leaks the extension
to the customer. Originating both legs from the PBX and controlling caller-ID on
each leg is the only place the masking can be enforced end-to-end — so that is
what this service does.

## Architecture

```
CRM UI ──POST /api/calls/click-to-call──▶ QueueRelayService ──▶ AsteriskDriver ──▶ FreePBX/Asterisk
                                               │                    ├─ RealAmiDriver (AMI Originate)
                                               │                    └─ MockAmiDriver (no PBX needed)
                                               └──▶ RelayStore (masked call records)
```

| Path | Responsibility |
| --- | --- |
| `src/config.ts` | Environment-driven configuration |
| `src/asterisk/` | `AsteriskDriver` interface + real AMI and mock drivers |
| `src/relay/QueueRelayService.ts` | Core two-leg originate + number masking |
| `src/relay/phone.ts` | E.164 normalisation and masking |
| `src/relay/RelayStore.ts` | In-memory (swappable) call records |
| `src/routes/calls.ts` | HTTP endpoints |
| `dialplan/crm-queue-relay.conf` | Sample Asterisk dialplan (the second leg) |

## Getting started

```bash
npm install
cp .env.example .env      # defaults to the mock driver
npm test                  # unit + route tests, no PBX required
npm run dev               # start the service on http://localhost:3000
```

By default `ASTERISK_DRIVER=mock`, so the service runs end-to-end with a
simulated PBX. Point it at a real FreePBX box by setting `ASTERISK_DRIVER=ami`
and the `AMI_*` variables (see `.env.example`).

## HTTP API

### `POST /api/calls/click-to-call`

```json
{
  "agentExtension": "1001",
  "customerNumber": "9876543210",
  "crmReference": "lead-42"
}
```

Bare national numbers get `DEFAULT_COUNTRY_CODE` (default `+91`) prepended.

Response `202 Accepted` (the originate is queued at the PBX; the call is not yet
bridged):

```json
{
  "callId": "b1c9…",
  "status": "accepted",
  "agentExtensionMasked": "****",
  "customerNumberMasked": "+9198****3210",
  "message": "Originate successfully queued (mock)"
}
```

- `400` — missing fields or an unparseable number.
- `502` — the PBX rejected the originate (`status: "failed"`).

### `GET /api/calls/:callId`

Returns the last known, **masked** record for a call, for CRM polling.

### `GET /health`

```json
{ "status": "ok", "pbxConnected": true }
```

## FreePBX / Asterisk setup

1. Create an AMI user (Settings → Asterisk Manager Users) with `originate`
   permission and set the `AMI_*` variables to match.
2. Install `dialplan/crm-queue-relay.conf` (see the header comment in that
   file) and set your Airtel trunk name in the `AIRTEL_TRUNK` placeholder.
3. `dialplan reload`, then set `ASTERISK_DRIVER=ami`.

## Notes / next steps

- The relay store is in-memory; swap `InMemoryRelayStore` for Postgres/Redis to
  keep history across restarts (the `RelayStore` interface is the seam).
- Live call progress (ringing/answered/hung-up) can be added by subscribing to
  AMI events keyed on the `CRM_CALL_ID` channel variable.
- Call recording / whisper can hang off the `crm-relay-answer` sub-routine in
  the dialplan.
