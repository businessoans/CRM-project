# Go-live guide — first outbound calls

Practical, ordered steps to get telecallers dialing. Pair this with
[`RUNBOOK.md`](RUNBOOK.md) (the full stand-up) — this file focuses on **day 1**
and the two things that trip people up: getting a softphone registered and
getting the trunk to actually pass calls.

## Critical path (the short list)

1. **A PBX host that can route to the Airtel `10.x` SBC/media IPs.** If you
   don't have this, nothing else matters — sort it first.
2. Asterisk 18+ installed, `pbx/asterisk/*` filled and copied to `/etc/asterisk/`.
3. Trunk shows **Registered**.
4. One agent extension + a registered softphone.
5. One successful test call out.

Steps 3–5 are the "phone rings today" milestone. Click-to-call from the CRM
cockpit and screen-pop come after (see §4 and RUNBOOK §4).

## 0. Fill the configs safely

Don't hand-edit secrets into the templates. Instead:

```bash
cp pbx/fill.env.example pbx/fill.env      # gitignored
# edit pbx/fill.env — paste your ROTATED Airtel + generated secrets
node pbx/fill-config.mjs                   # writes pbx/_filled/ (gitignored)
```

Then copy `pbx/_filled/asterisk/*.conf` to `/etc/asterisk/` and
`pbx/_filled/connector/.env` to `/opt/airtel-crm-connector/.env` (chmod 600).
Generate fresh secrets with `openssl rand -hex 24` (and `-hex 12` for agent SIP
passwords). **Rotate anything that was previously shared** before go-live.

## 1. Softphone setup (per agent)

Any SIP softphone works. The extension number **must equal the agent's CRM
`ecode`**.

**Zoiper (desktop/mobile)**
- Account/username: `1001` (the extension)
- Password: the `[1001-auth]` password from `pjsip.conf`
- Domain / host: the **PBX LAN IP** (e.g. `10.0.0.20`), port `5060`
- Transport: UDP
- (Leave outbound proxy / STUN empty on a LAN.)

**MicroSIP (Windows)**
- SIP Server: `<PBX IP>`
- Username: `1001` · Domain: `<PBX IP>` · Login: `1001` · Password: `<1001 pw>`
- Transport: UDP

**Confirm it registered:**
```bash
asterisk -rx "pjsip show contacts"      # expect a line for 1001 with status Avail
asterisk -rx "pjsip show endpoint 1001"
```
If it doesn't show up, it's almost always: wrong host IP, wrong password, or a
firewall between the phone and the PBX blocking UDP 5060.

## 2. Place the first outbound call

The `from-internal` dialplan prepends `91`, so from the softphone just dial a
**10-digit mobile**. Watch it happen:

```bash
asterisk -rvvv
# then place the call; you'll see the Dial to PJSIP/91XXXXXXXXXX@airtel
```

If it connects and rings the mobile — you're live. Repeat §1 for each agent.

## 3. Trunk debug playbook

**Trunk won't register** (`pjsip show registrations` not `Registered`):
```bash
asterisk -rx "pjsip set logger on"       # log SIP to the CLI
asterisk -rx "pjsip send registration airtel_reg"
asterisk -rvvv
```
- `401/407` then success → normal (auth challenge). Stuck on `401` → wrong SIP
  password or `username`/`from_user` mismatch with the sheet.
- `403 Forbidden` → Airtel hasn't whitelisted your Customer IP, or the source IP
  Asterisk registers from isn't the provisioned one.
- No response at all → firewall: SIP UDP 5060 to the SBC IP is blocked, or the
  host has no route into the `10.x` subnet.

**Call fails after dialling:**
- `404 Not Found` / `484 Address Incomplete` → number format. Airtel may want
  the digits differently. In `extensions.conf`, the outbound line dials
  `PJSIP/91${EXTEN}@airtel`; try without the `91`, or E.164 `+91…`, until one
  connects. Tell me the exact SIP response and I'll set the pattern.
- Ringing but **no audio / one-way audio** → RTP. Open UDP `10000–20000` to the
  four media IPs both directions; set `direct_media=no` (already set); check NAT
  if the PBX is behind one.
- `488 Not Acceptable Here` → codec mismatch. Ensure `alaw`/`ulaw` are allowed;
  if `g729` is enabled without the licensed module, remove it (it falls back to
  alaw, but some stacks reject the offer).

**Useful one-liners:**
```bash
asterisk -rx "pjsip show registrations"
asterisk -rx "pjsip show contacts"
asterisk -rx "core show channels"          # live calls
asterisk -rx "pjsip set logger off"
```

## 4. CRM click-to-call — the ARI reachability blocker

Click-to-call from the CRM cockpit is driven by the CRM backend calling
Asterisk **ARI**. The catch: your Customer IP is private (`10.x`), so a
cloud/serverless CRM backend (e.g. Vercel) **cannot reach it directly**. Until
ARI is exposed on a public, allow-listed hostname, the 📞 button won't work —
but agents can still dial from their softphones (§2), and inbound screen-pop +
CDR work without it (the connector pushes *out* to the CRM).

Options to expose ARI (`<PBX>:8089`) to the CRM backend, safest first:

1. **WireGuard VPN** between the CRM's egress and the PBX — ARI stays on a
   private address, no public exposure. Best if the CRM backend has a fixed
   egress you control.
2. **Reverse proxy (nginx/Caddy) with TLS + an allow-list** in front of ARI,
   restricted to the CRM's egress IP range, plus HTTP basic/ARI auth. Public
   hostname, but locked down.
3. **Cloudflare Tunnel / similar** from the PBX outbound — no inbound firewall
   hole, authenticated at the edge. Quick to stand up.

Whichever you pick, then set on the CRM (Production):
```
ASTERISK_ARI_URL=https://<public-ari-host>:8089/ari
ASTERISK_ARI_USER=crm
ASTERISK_ARI_PASSWORD=<the ari.conf password>
```
Never expose ARI wide-open — origination is money.

## 5. Turn on screen-pop + CDR (connector)

Doesn't need public ARI. On the PBX:
```bash
# manager.conf filled, and cdr_manager.conf -> [general] enabled = yes
cd /opt/airtel-crm-connector
node --test              # optional: run the unit tests from the repo copy
systemctl enable --now airtel-crm-connector
journalctl -u airtel-crm-connector -f     # expect: AMI login OK
```
Place a test call; the connector should POST a `ringing` event and, at hangup, a
`cdr`. A `heartbeat forwarded=… retried=… failed=…` line prints periodically.

## Deferred (not needed to start calling)

Call recording (`MixMonitor` is already in the dialplan — just set
`RECORDING_URL_BASE`) and the AI audit worker. Enable once calls are flowing.
