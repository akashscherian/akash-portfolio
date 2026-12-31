import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIMITS, WINDOW_SECONDS, MAX_PACKETS, SCANNER, FLOODER, SCAN_PORTS, FLOOD_PACKETS, ATTACK_SECONDS,
  protocolName, isEncrypted, makePacket, runSecurityAnalysis, alertText, trim, createTraffic,
} from "../js/logic/packets.js";

const from = (source, dstPort, extra) => makePacket({ transport: "TCP", source, srcPort: 50000, dstPort, time: 0, ...extra });
const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));

/* Plays traffic the way the page does and calls check after every step */
function play(traffic, seconds, check, start = 0, packets = [], step = 0.1) {
  for (let i = 1; i <= Math.round(seconds / step); i++) {
    const now = start + i * step;
    packets.push(...traffic.until(now));
    trim(packets, now);
    check(runSecurityAnalysis(packets), packets, now);
  }
  return packets;
}

test("protocols are named by port, in either direction", () => {
  const name = (transport, srcPort, dstPort) => protocolName({ transport, srcPort, dstPort });
  assert.equal(name("TCP", 50000, 80), "HTTP");
  assert.equal(name("TCP", 80, 50000), "HTTP");
  assert.equal(name("TCP", 50000, 443), "HTTPS");
  assert.equal(name("TCP", 443, 50000), "HTTPS");
  assert.equal(name("TCP", 443, 80), "HTTP", "80 is checked first, as in Python");
  assert.equal(name("TCP", 50000, 22), "TCP");
  assert.equal(name("TCP", 50000, 53), "TCP", "DNS is only named over UDP");
  assert.equal(name("UDP", 50000, 53), "DNS");
  assert.equal(name("UDP", 53, 50000), "DNS");
  assert.equal(name("UDP", 50000, 443), "UDP");
  assert.equal(name("ICMP"), "ICMP");
  assert.equal(name("GRE"), "Other");
});

test("encrypted is a guess from port 443 or the protocol name", () => {
  assert.equal(from("a", 443).encrypted, true);
  assert.equal(makePacket({ transport: "UDP", srcPort: 443, dstPort: 50000 }).encrypted, true);
  assert.equal(from("a", 80).encrypted, false);
  assert.equal(from("a", 22).encrypted, false, "SSH traffic is named TCP, so the Python rule misses it");
  assert.equal(isEncrypted({ protocol: "SSH", srcPort: 1, dstPort: 2 }), true);
});

test("a port scan needs more than 20 different ports", () => {
  const ports = (count) => many(count, (i) => from("10.0.0.66", 1000 + i));
  assert.deepEqual(runSecurityAnalysis(ports(20)), []);
  assert.deepEqual(runSecurityAnalysis(ports(21)), [{ type: "scan", source: "10.0.0.66", count: 21 }]);
  assert.deepEqual(runSecurityAnalysis([...ports(20), ...ports(20)]), [], "repeats do not count twice");
  assert.deepEqual(runSecurityAnalysis(many(21, (i) => from(i % 2 ? "10.0.0.1" : "10.0.0.2", 1000 + i))), [], "sources are counted apart");
  assert.deepEqual(runSecurityAnalysis(many(21, (i) => from("N/A", 1000 + i))), [], "packets without an address are left out");
});

test("a packet without a port counts as port 0, as in Python", () => {
  const ping = makePacket({ transport: "ICMP", source: "10.0.0.66" });
  assert.equal(runSecurityAnalysis([ping, ...many(20, (i) => from("10.0.0.66", 1000 + i))])[0].count, 21);
});

test("high traffic needs more than 1000 packets, and only names the busiest source", () => {
  const sent = (source, count) => many(count, () => from(source, 7000));
  assert.deepEqual(runSecurityAnalysis(sent("10.0.0.99", 1000)), []);
  assert.deepEqual(runSecurityAnalysis(sent("10.0.0.99", 1001)), [{ type: "traffic", source: "10.0.0.99", count: 1001 }]);
  assert.deepEqual(
    runSecurityAnalysis([...sent("10.0.0.98", 1001), ...sent("10.0.0.99", 1002)]),
    [{ type: "traffic", source: "10.0.0.99", count: 1002 }],
  );
  assert.deepEqual(runSecurityAnalysis([]), []);
});

test("the warnings read as sentences", () => {
  assert.equal(alertText({ type: "scan", source: SCANNER, count: 21 }), "Possible port scan from 10.0.0.66: 21 ports reached");
  assert.equal(alertText({ type: "traffic", source: FLOODER, count: 1001 }), "High traffic from 10.0.0.99: 1,001 packets");
});

test("the window drops old packets and never grows past the cap", () => {
  const packets = [0, 1, 5, 10].map((time) => from("a", 1, { time }));
  assert.equal(trim(packets, 11), 2);
  assert.deepEqual(packets.map((p) => p.time), [5, 10]);
  const full = many(MAX_PACKETS + 7, (i) => from("a", 1, { time: i / 1000 }));
  trim(full, 6);
  assert.equal(full.length, MAX_PACKETS);
  assert.equal(full.at(-1).time, (MAX_PACKETS + 6) / 1000, "the newest are kept");
});

test("normal traffic never sets off a warning in 10 minutes, for 6 seeds", () => {
  for (const seed of [1, 2, 3, 42, 1234, 987654321]) {
    const seen = new Set();
    let last = 0;
    play(createTraffic(seed), 600, (alerts, packets, now) => {
      assert.deepEqual(alerts, [], `seed ${seed} at ${now.toFixed(1)} s`);
      for (let i = packets.length - 1; i >= 0 && packets[i].time > last; i--) seen.add(packets[i].protocol);
      last = now;
    });
    assert.deepEqual([...seen].sort(), ["DNS", "HTTP", "HTTPS", "ICMP", "TCP", "UDP"]);
  }
});

test("only private and documentation addresses appear, in time order", () => {
  const allowed = /^(10\.|192\.168\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/;
  const traffic = createTraffic(5);
  traffic.attack("scan", 0);
  traffic.attack("flood", 0);
  const packets = [...traffic.until(2), ...traffic.until(60)];
  for (const [i, p] of packets.entries()) {
    assert.match(p.source, allowed);
    assert.match(p.target, allowed);
    assert.ok(i === 0 || packets[i - 1].time <= p.time);
  }
});

for (const [type, source, first, total] of [
  ["scan", SCANNER, LIMITS.ports + 1, SCAN_PORTS.length],
  ["flood", FLOODER, LIMITS.packets + 1, FLOOD_PACKETS],
]) {
  test(`a ${type} sets off exactly its own warning, then the window clears it`, () => {
    const traffic = createTraffic(9);
    const packets = play(traffic, 12, () => {});
    assert.equal(traffic.attack(type, 12), true);
    assert.equal(traffic.attack(type, 12), false, "the same attack does not run twice at once");
    const kinds = new Set();
    const counts = [];
    let clearedAt = 0;
    play(traffic, 16, (alerts, _, now) => {
      for (const alert of alerts) {
        kinds.add(`${alert.type} ${alert.source}`);
        counts.push(alert.count);
      }
      if (!alerts.length && counts.length) clearedAt ||= now;
    }, 12, packets, 0.002);
    assert.deepEqual([...kinds], [`${type === "scan" ? "scan" : "traffic"} ${source}`]);
    assert.equal(counts[0], first, "it fires on the first packet over the limit");
    assert.equal(Math.max(...counts), total);
    assert.ok(clearedAt > 12 + WINDOW_SECONDS && clearedAt < 12 + WINDOW_SECONDS + ATTACK_SECONDS);
    assert.equal(traffic.attacking(type), false);
  });
}

test("clearing stops an attack halfway", () => {
  const traffic = createTraffic(3);
  traffic.attack("scan", 0);
  traffic.until(1);
  traffic.stopAttacks();
  assert.equal(traffic.attacking("scan"), false);
  assert.ok(traffic.until(5).every((p) => p.source !== SCANNER));
});
