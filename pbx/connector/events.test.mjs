import assert from "node:assert/strict";
import { test } from "node:test";

import {
  backoffDelay,
  buildCdr,
  buildStateEvent,
  extenFromChannel,
  isLoginSuccess,
  mapDirection,
  parseFrames,
  parsePacket,
  pickAgentExten,
  pickCustomer,
} from "./events.mjs";

test("parsePacket parses Key: Value lines", () => {
  const pkt = parsePacket("Event: DialBegin\r\nChannel: PJSIP/1001-0001\r\nUniqueid: 123");
  assert.equal(pkt.Event, "DialBegin");
  assert.equal(pkt.Channel, "PJSIP/1001-0001");
  assert.equal(pkt.Uniqueid, "123");
});

test("parseFrames extracts complete packets and keeps the partial remainder", () => {
  const buf = "Event: A\r\nX: 1\r\n\r\nEvent: B\r\nY: 2\r\n\r\nEvent: C\r\nZ: 3"; // C is incomplete
  const { packets, rest } = parseFrames(buf);
  assert.equal(packets.length, 2);
  assert.equal(packets[0].Event, "A");
  assert.equal(packets[1].Event, "B");
  assert.equal(rest, "Event: C\r\nZ: 3");
});

test("parseFrames returns nothing when no full packet is present", () => {
  const { packets, rest } = parseFrames("Event: A\r\nX: 1");
  assert.equal(packets.length, 0);
  assert.equal(rest, "Event: A\r\nX: 1");
});

test("isLoginSuccess recognises a successful auth response", () => {
  assert.equal(isLoginSuccess({ Response: "Success", Message: "Authentication accepted" }), true);
  assert.equal(isLoginSuccess({ Response: "Error", Message: "Authentication failed" }), false);
  assert.equal(isLoginSuccess({ Response: "Success", Message: "Pong" }), false);
});

test("mapDirection distinguishes inbound/outbound/unknown", () => {
  assert.equal(mapDirection({ Context: "from-airtel" }), "inbound");
  assert.equal(mapDirection({ Channel: "PJSIP/airtel-00001" }), "inbound");
  assert.equal(mapDirection({ Context: "from-internal" }), "outbound");
  assert.equal(mapDirection({ DestChannel: "PJSIP/airtel-00002" }), "outbound");
  assert.equal(mapDirection({ Context: "somewhere-else" }), "unknown");
});

test("mapDirection honours a custom trunk name", () => {
  assert.equal(mapDirection({ Channel: "PJSIP/mytrunk-1" }, "mytrunk"), "inbound");
});

test("extenFromChannel pulls the extension from a channel string", () => {
  assert.equal(extenFromChannel("PJSIP/1001-00000abc"), "1001");
  assert.equal(extenFromChannel("SIP/1002-xyz"), "1002");
  assert.equal(extenFromChannel(""), null);
  assert.equal(extenFromChannel(undefined), null);
});

test("pickCustomer chooses the external party per direction", () => {
  assert.equal(pickCustomer({ CallerIDNum: "9998887776" }, "inbound"), "9998887776");
  assert.equal(pickCustomer({ DestExten: "919998887776" }, "outbound"), "919998887776");
  assert.equal(pickCustomer({}, "outbound"), null);
});

test("pickAgentExten resolves the agent per direction", () => {
  // inbound: parse from the destination channel being rung
  assert.equal(pickAgentExten({ DestChannel: "PJSIP/1001-1" }, "inbound"), "1001");
  // outbound: originating channel's caller id / exten
  assert.equal(pickAgentExten({ CallerIDNum: "1002" }, "outbound"), "1002");
  assert.equal(pickAgentExten({ Channel: "PJSIP/1003-9" }, "outbound"), "1003");
});

test("buildStateEvent produces a ringing payload", () => {
  const ev = {
    Event: "DialBegin",
    Context: "from-internal",
    Channel: "PJSIP/1001-1",
    DestExten: "919998887776",
    Linkedid: "call-1",
  };
  const out = buildStateEvent("ringing", ev, { trunkName: "airtel", at: "2026-07-25T00:00:00.000Z" });
  assert.equal(out.type, "ringing");
  assert.equal(out.direction, "outbound");
  assert.equal(out.providerCallId, "call-1");
  assert.equal(out.agentExten, "1001");
  assert.equal(out.customerNumber, "919998887776");
  assert.equal(out.at, "2026-07-25T00:00:00.000Z");
});

test("buildCdr maps an outbound call record and builds a recording URL", () => {
  const ev = {
    Event: "Cdr",
    DestChannel: "PJSIP/airtel-1", // outbound
    UniqueID: "u-42",
    Source: "1001",
    Destination: "919998887776",
    StartTime: "2026-07-25 10:00:00",
    AnswerTime: "2026-07-25 10:00:05",
    EndTime: "2026-07-25 10:01:00",
    Duration: "60",
    BillableSeconds: "55",
    Disposition: "ANSWERED",
    UserField: "12345",
  };
  const cdr = buildCdr(ev, { trunkName: "airtel", recordingUrlBase: "https://rec.example/x" });
  assert.equal(cdr.direction, "outbound");
  assert.equal(cdr.providerCallId, "u-42");
  assert.equal(cdr.customerNumber, "919998887776");
  assert.equal(cdr.talkSec, "55");
  assert.equal(cdr.disposition, "ANSWERED");
  assert.equal(cdr.leadId, "12345");
  assert.equal(cdr.recordingUrl, "https://rec.example/x/u-42.wav");
});

test("buildCdr leaves recordingUrl null when no base is set", () => {
  const cdr = buildCdr({ UniqueID: "u-1", Context: "from-airtel", Source: "999" }, {});
  assert.equal(cdr.recordingUrl, null);
  assert.equal(cdr.direction, "inbound");
  assert.equal(cdr.customerNumber, "999"); // inbound: customer is the source
});

test("buildCdr only accepts a numeric UserField as leadId", () => {
  assert.equal(buildCdr({ UserField: "abc" }, {}).leadId, null);
  assert.equal(buildCdr({ UserField: "77" }, {}).leadId, "77");
});

test("backoffDelay grows exponentially and is capped", () => {
  // rand=0 -> deterministic: exp - 10% of exp
  const d0 = backoffDelay(0, { baseMs: 1000, capMs: 30000, rand: () => 0 });
  const d1 = backoffDelay(1, { baseMs: 1000, capMs: 30000, rand: () => 0 });
  const d5 = backoffDelay(5, { baseMs: 1000, capMs: 30000, rand: () => 0 });
  assert.equal(d0, 900); // 1000 - 100
  assert.equal(d1, 1800); // 2000 - 200
  assert.equal(d5, 27000); // capped at 30000 - 3000
  // jitter stays within the +10% band
  const hi = backoffDelay(0, { baseMs: 1000, capMs: 30000, rand: () => 1 });
  assert.equal(hi, 1100); // 900 + 0.2*1000
});
