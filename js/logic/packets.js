/* The rules of the Network Packet Analyzer, ported from src/analysis.py,
   plus a generator for simulated traffic. No DOM in here. */

export const LIMITS = { ports: 20, packets: 1000 };
export const PROTOCOLS = ["HTTPS", "HTTP", "DNS", "TCP", "UDP", "ICMP"];

/* The Python app checks everything it holds, up to 5000 packets. Here traffic never
   stops, so the rules look at the last 10 seconds instead. The limits are the same. */
export const WINDOW_SECONDS = 10;
export const MAX_PACKETS = 5000;

export const SCANNER = "10.0.0.66";
export const FLOODER = "10.0.0.99";
const TARGET = "192.168.1.20";

/* get_protocol_name */
export function protocolName({ transport, srcPort = 0, dstPort = 0 }) {
  const uses = (port) => srcPort === port || dstPort === port;
  if (transport === "TCP") return uses(80) ? "HTTP" : uses(443) ? "HTTPS" : "TCP";
  if (transport === "UDP") return uses(53) ? "DNS" : "UDP";
  if (transport === "ICMP") return "ICMP";
  return "Other";
}

/* The "Encrypted" column: a guess from the protocol name and port, not a look inside */
export function isEncrypted({ protocol, srcPort = 0, dstPort = 0 }) {
  return protocol === "HTTPS" || protocol === "SSH" || srcPort === 443 || dstPort === 443;
}

export function makePacket({ srcPort = 0, dstPort = 0, flag = "", ...rest }) {
  const packet = { srcPort, dstPort, flag, ...rest };
  packet.protocol = protocolName(packet);
  packet.encrypted = isEncrypted(packet);
  return packet;
}

/* source -> { count, ports }. As in Python, a packet without a port counts as port 0. */
export function tally(packets) {
  const sources = new Map();
  for (const { source, dstPort } of packets) {
    let entry = sources.get(source);
    if (!entry) sources.set(source, entry = { count: 0, ports: new Set() });
    entry.count++;
    entry.ports.add(dstPort);
  }
  return sources;
}

/* run_security_analysis */
export function runSecurityAnalysis(packets, sources = tally(packets)) {
  const alerts = [];
  let busiest = null;
  for (const [source, { count, ports }] of sources) {
    if (source !== "N/A" && ports.size > LIMITS.ports) alerts.push({ type: "scan", source, count: ports.size });
    if (!busiest || count > busiest.count) busiest = { source, count };
  }
  if (busiest?.count > LIMITS.packets) alerts.push({ type: "traffic", ...busiest });
  return alerts;
}

export function alertText({ type, source, count }) {
  return type === "scan"
    ? `Possible port scan from ${source}: ${count} ports reached`
    : `High traffic from ${source}: ${count.toLocaleString("en-US")} packets`;
}

/* Drops packets that are too old, or over the cap. Packets are in time order. */
export function trim(packets, now) {
  let drop = Math.max(0, packets.length - MAX_PACKETS);
  while (drop < packets.length && packets[drop].time <= now - WINDOW_SECONDS) drop++;
  if (drop) packets.splice(0, drop);
  return drop;
}

/* Small seeded random generator (mulberry32), so a run can be repeated */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ROUTER = "192.168.1.1";
const CLIENTS = [11, 12, 14, 17, 23, 24, 31, 38].map((n) => `192.168.1.${n}`);
const SECURE_SITES = ["203.0.113.10", "203.0.113.24", "198.51.100.7", "198.51.100.80", "192.0.2.44"];
const PLAIN_SITES = ["192.0.2.8", "198.51.100.23"];

/* In the order a scanner might try them. 80 and 443 land in the HTTP and HTTPS lanes. */
export const SCAN_PORTS = [
  21, 22, 23, 25, 53, 80, 110, 111, 135, 139, 143, 389, 443, 445, 587, 993, 1433, 1521,
  2049, 3306, 3389, 5060, 5432, 5900, 6379, 8000, 8080, 8443, 9200, 27017,
];
export const FLOOD_PACKETS = 1250;
export const ATTACK_SECONDS = 3;

/* Each pair of machines keeps one connection open, so it always uses the same client port */
function clientPort(client, server) {
  let hash = 7;
  for (const char of client + server) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return 49152 + (hash % 16000);
}

export function createTraffic(seed = 1) {
  const random = seeded(seed);
  const between = (min, max) => min + random() * (max - min);
  const whole = (min, max) => Math.floor(between(min, max + 1));
  const pick = (list) => list[Math.floor(random() * list.length)];
  const gap = (mean) => Math.min(mean * 4, -Math.log(1 - random()) * mean);

  let nextId = 1;
  let queue = [];
  let attacks = [];

  function add(time, transport, source, srcPort, target, dstPort, size, flag) {
    queue.push(makePacket({ id: nextId++, time, transport, source, srcPort, target, dstPort, size, flag }));
  }
  /* One exchange between a client and a server, in both directions */
  function talk(transport, client, server, port) {
    const own = transport === "ICMP" ? 0 : clientPort(client, server);
    return {
      ask: (time, size, flag) => add(time, transport, client, own, server, port, size, flag),
      answer: (time, size, flag) => add(time, transport, server, port, client, own, size, flag),
    };
  }
  function lookup(time, client) {
    const dns = talk("UDP", client, ROUTER, 53);
    dns.ask(time, whole(70, 90));
    dns.answer(time + 0.06, whole(110, 260));
  }

  /* Each habit runs on its own clock and returns the wait until it runs again */
  const habits = [
    function securePage(time) {
      const client = pick(CLIENTS);
      if (random() < 0.45) lookup(time, client);
      const site = talk("TCP", client, pick(SECURE_SITES), 443);
      let at = time + 0.12;
      site.ask(at, whole(320, 760));
      for (let left = whole(3, 13); left > 0; left--) {
        at += between(0.018, 0.045);
        site.answer(at, left === 1 ? whole(120, 700) : whole(900, 1460));
        if (left % 4 === 0) site.ask(at + 0.008, 66);
      }
      return gap(0.95);
    },
    function plainPage(time) {
      const site = talk("TCP", pick(CLIENTS), pick(PLAIN_SITES), 80);
      let at = time;
      site.ask(at, whole(180, 420));
      for (let left = whole(2, 5); left > 0; left--) site.answer(at += between(0.07, 0.11), whole(500, 1460));
      return 0.4 + gap(2);
    },
    function nameLookup(time) {
      lookup(time, pick(CLIENTS));
      return gap(1.6);
    },
    function ping(time) {
      const router = talk("ICMP", "192.168.1.24", ROUTER, 0);
      router.ask(time, 98);
      router.answer(time + 0.1, 98);
      return 1;
    },
    function videoCall(time) {
      const call = talk("UDP", "192.168.1.31", "198.51.100.40", 3478);
      const end = time + between(2.5, 5.5);
      for (let at = time, i = 0; at < end; at += between(0.055, 0.075), i++) {
        call[i % 2 ? "answer" : "ask"](at, i % 6 < 2 ? whole(700, 1100) : whole(120, 260));
      }
      return end - time + between(1.2, 3);
    },
    function webOverUdp(time) {
      const site = talk("UDP", pick(CLIENTS), "203.0.113.24", 443);
      site.ask(time, 1250);
      for (let i = 1; i < 5; i++) site.answer(time + i * 0.04, whole(600, 1250));
      return 1 + gap(4);
    },
    function remoteShell(time) {
      const shell = talk("TCP", "192.168.1.12", TARGET, 22);
      let at = time;
      for (let keys = whole(3, 9); keys > 0; keys--) {
        shell.ask(at, whole(90, 120));
        shell.answer(at + 0.03, whole(90, 220));
        at += between(0.09, 0.2);
      }
      return at - time + 0.5 + gap(1.2);
    },
    function database(time) {
      const db = talk("TCP", pick(CLIENTS.slice(0, 4)), "192.168.1.21", 5432);
      db.ask(time, whole(140, 500));
      for (let i = whole(1, 4); i > 0; i--) db.answer(time + i * 0.05, whole(300, 1400));
      return 0.5 + gap(2.4);
    },
  ].map((run) => ({ run, next: gap(1) }));

  const attackTypes = {
    scan: (start) => {
      const port = whole(40000, 60000);
      const step = ATTACK_SECONDS / SCAN_PORTS.length;
      return SCAN_PORTS.map((target, i) => () => add(start + i * step, "TCP", SCANNER, port, TARGET, target, 60, "SYN"));
    },
    flood: (start) => {
      const port = whole(40000, 60000);
      const step = ATTACK_SECONDS / FLOOD_PACKETS;
      return Array.from({ length: FLOOD_PACKETS }, (_, i) => () => add(start + i * step, "UDP", FLOODER, port, TARGET, 7000, whole(900, 1200)));
    },
  };

  return {
    /* Every packet up to this moment, in time order */
    until(now) {
      for (const habit of habits) {
        while (habit.next <= now) habit.next += habit.run(habit.next);
      }
      const due = queue.filter((packet) => packet.time <= now).sort((a, b) => a.time - b.time || a.id - b.id);
      queue = queue.filter((packet) => packet.time > now);
      attacks = attacks.filter((attack) => attack.end > now);
      return due;
    },
    attack(type, now) {
      if (this.attacking(type)) return false;
      for (const send of attackTypes[type](now + 0.05)) send();
      attacks.push({ type, end: now + 0.05 + ATTACK_SECONDS });
      return true;
    },
    attacking: (type) => attacks.some((attack) => attack.type === type),
    stopAttacks() {
      attacks = [];
      queue = queue.filter(({ source }) => source !== SCANNER && source !== FLOODER);
    },
  };
}

const SERVICES = {
  21: "file transfer", 22: "remote shell", 23: "old remote shell", 25: "email", 53: "name lookup", 80: "web",
  110: "email", 143: "email", 443: "secure web", 445: "file sharing", 993: "email", 1433: "database", 1521: "database",
  3306: "database", 3389: "remote desktop", 3478: "video call", 5432: "database", 5900: "remote desktop", 6379: "database",
  8000: "web", 8080: "web", 9200: "search", 27017: "database",
};
export const serviceName = (port) => SERVICES[port] ?? "";

/* What someone reading this packet on the way would see. Made up, but the same every time. */
export function contents({ id, protocol, dstPort, srcPort, flag, encrypted, source }) {
  const asks = dstPort < srcPort;
  if (flag === "SYN") return "Nothing. It only asks whether this port is open.";
  if (source === FLOODER) return "Filler. Its only job is to take up space.";
  if (protocol === "ICMP") return id % 2 ? "Are you there?" : "Still here.";
  if (protocol === "DNS") return asks ? "Where do I find example.com?" : "example.com is at 203.0.113.10";
  if (protocol === "HTTP") return asks ? "GET /menu.html HTTP/1.1  Host: example.com" : "<h1>Today: lentil soup, 4.50</h1>";
  if (dstPort === 5432) return "SELECT name, room FROM staff";
  if (srcPort === 5432) return "Meyer, 204 | Okafor, 117 | Lindqvist, 310";
  const random = seeded(id);
  const bytes = Array.from({ length: 14 }, () => Math.floor(random() * 256).toString(16).padStart(2, "0"));
  return `${bytes.join(" ")} …${encrypted || dstPort === 22 || srcPort === 22 ? " (scrambled)" : ""}`;
}
