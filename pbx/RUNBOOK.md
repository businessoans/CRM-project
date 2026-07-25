# Telephony stand-up runbook — Airtel PBX → CRM

On-premise Asterisk + Airtel SIP trunk feeding the CRM's telephony features
(click-to-call, screen-pop, CDR, optional call-audit). Everything here runs on
**your** hardware and connects to the CRM over HTTPS webhooks + ARI.

> **Secrets policy.** Every config file in this directory is a **template** with
> `<<PLACEHOLDER>>` values. Fill real passwords/IPs only in the deployed copies
> (under `/etc/asterisk/` and `/opt/airtel-crm-connector/.env`, all `chmod 600`).
> **Never commit filled values.** Generate secrets with e.g. `openssl rand -hex 24`.

## Secrets & where each one lives

Generate each of these and set the SAME value in both listed places. Keep them
out of git.

| Secret | Set in |
|---|---|
| AMI secret | `asterisk/manager.conf` `[connector]` ↔ connector `.env` (`AMI_SECRET`) |
| ARI password | `asterisk/ari.conf` `[crm]` ↔ CRM env (`ASTERISK_ARI_PASSWORD`) |
| Webhook secret | CRM secret store ↔ connector `.env` (`TELEPHONY_WEBHOOK_SECRET`) |
| Agent SIP passwords | `asterisk/pjsip.conf` `[100x-auth]` ↔ each agent's softphone |
| Airtel SIP password | `asterisk/pjsip.conf` `[airtel_auth]` (from the Airtel sheet) |

Trunk facts to fill from the Airtel provisioning sheet: Customer IP, SBC IP, the
four Media IPs, SIP user (`+91…@<ims-domain>`), pilot DID and DID range, codecs.

## 0. Only two things to decide

- **Agents:** add a `[100x]` trio per telecaller in `pjsip.conf` (extension =
  their CRM `ecode`); 1001/1002 are included as examples.
- **ARI public reachability** — see the ⚠️ in §4. The Customer IP is private, so
  click-to-call needs a public ingress to ARI.

## 1. PBX host

- Must sit **on the Airtel circuit** — the SBC/media IPs are `10.x.x.x`; a public
  cloud VM with no route into that subnet will not work.
- Sizing: ~50 channels ≈ 4 vCPU / 8 GB / 100 GB+ disk (recordings dominate).
- Install **Asterisk 18+** (or FreePBX).

## 2. Asterisk config

1. Copy the files from `asterisk/` in this directory to `/etc/asterisk/`
   (`pjsip.conf`, `extensions.conf`, `ari.conf`, `manager.conf`, `rtp.conf`).
2. Replace every `<<PLACEHOLDER>>` with your sheet/generated values.
3. Add one `[100x]` endpoint/auth/aor block per agent in `pjsip.conf` — the
   extension number **must equal that agent's CRM `ecode`**.
4. Enable HTTP for ARI in `http.conf` (see header of `ari.conf`), TLS on 8089.
5. `cdr_manager.conf` → `[general] enabled = yes` (so CDR events reach the connector).
6. Firewall toward Airtel only: SIP UDP 5060 ↔ SBC IP; RTP UDP 10000–20000 ↔ the
   four media IPs. Open ARI 8089 only to the CRM's egress.
7. `asterisk -rx "pjsip show registrations"` → trunk should read **Registered**.

## 3. Connector (AMI → CRM webhooks)

```bash
sudo mkdir -p /opt/airtel-crm-connector
sudo cp connector.mjs package.json /opt/airtel-crm-connector/     # from pbx/connector/
sudo cp .env.example /opt/airtel-crm-connector/.env               # then fill placeholders
sudo chown -R asterisk:asterisk /opt/airtel-crm-connector
sudo chmod 600 /opt/airtel-crm-connector/.env
# fill AMI_SECRET, CRM_BASE_URL, TELEPHONY_WEBHOOK_SECRET (+ RECORDING_URL_BASE) first
sudo cp airtel-crm-connector.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now airtel-crm-connector
journalctl -u airtel-crm-connector -f
```

## 4. CRM-side env — click-to-call

Set these in the CRM deployment's environment (values match the PBX side), then
redeploy:

```
TELEPHONY_PROVIDER=asterisk
TELEPHONY_DEFAULT_CC=91
TELEPHONY_OUTBOUND_CALLERID=<<PILOT_DID>>
TELEPHONY_WEBHOOK_SECRET=<<TELEPHONY_WEBHOOK_SECRET>>
ASTERISK_ARI_URL=https://<<PUBLICLY-REACHABLE PBX host>>:8089/ari
ASTERISK_ARI_USER=crm
ASTERISK_ARI_PASSWORD=<<ARI_PASSWORD>>
ASTERISK_DIAL_CONTEXT=from-internal
ASTERISK_AGENT_TECH=PJSIP
```

> ⚠️ **`ASTERISK_ARI_URL` must be publicly reachable from the CRM backend.** The
> Customer IP is private — serverless functions can't reach a 10.x address, so
> click-to-call fails until you expose ARI on a public hostname (allow-listed
> reverse proxy / VPN / tunnel → Customer IP :8089). Inbound screen-pop + CDR
> don't need this (the connector pushes OUT to the CRM).

## 5. Call-audit worker (optional, separate CPU box)

```bash
sudo apt update && sudo apt install -y python3-pip ffmpeg
pip3 install --break-system-packages faster-whisper requests anthropic
export SUPABASE_URL="https://<<SUPABASE_PROJECT>>.supabase.co"
export SUPABASE_SERVICE_KEY="<service-role key>"
export ANTHROPIC_API_KEY="<anthropic key>"
cd scripts/pbx-call-audit         # audit scripts are not part of this bundle
python3 transcribe_batch.py --dry --limit 50      # sanity
nohup python3 transcribe_batch.py --limit 100 > transcribe.log 2>&1 &
nohup python3 audit_batch.py --limit 100 > audit.log 2>&1 &
```
Needs `RECORDING_URL_BASE` set on the connector so `pbx_calls.recording_url`
is populated and recordings are fetchable.

## 6. Verify end-to-end

- Outbound: click **📞 Dial** in the cockpit → phone rings → row in `crm.pbx_calls`.
- Inbound: call a DID → connector posts a `ringing` event → screen-pop shows the
  resolved lead.
- Recording/QA: after a >60s call, run the audit worker → score/summary appears
  on the lead page.

```sql
-- quick pipeline check
select
  (select count(*) from crm.pbx_calls)             as calls,
  (select count(*) from crm.pbx_call_events)        as events,
  (select count(*) from crm.pbx_call_transcripts)   as transcribed,
  (select count(*) from crm.pbx_call_audits)        as audited;
```

## Operational notes

- **Secret rotation:** rotate a secret in all the places listed in the table
  above at once (PBX config + connector `.env` + CRM env), then restart the
  connector and reload Asterisk. Rotating only one side breaks auth.
- **Health:** `journalctl -u airtel-crm-connector -f` should show `AMI login OK`
  and periodic event forwarding. `pjsip show registrations` should stay
  `Registered`.
- **Recordings** are only produced when `MixMonitor` runs in the dialplan and
  `RECORDING_URL_BASE` is set; otherwise the audit pipeline has nothing to fetch.
