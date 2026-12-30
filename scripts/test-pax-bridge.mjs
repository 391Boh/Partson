// End-to-end check of public/downloads/partson-pax-bridge.ps1 against a fake
// PrivatBank PAX (JSON protocol over TCP, 0x00-delimited, PingDevice handshake
// with a leading 0x00) and a fake /api/shift-bridge. Needs PowerShell 7:
//   PWSH=/path/to/pwsh node scripts/test-pax-bridge.mjs
// Without PWSH (or pwsh on PATH) it is skipped. Scenarios: approved, declined,
// cancelled from the panel (interrupt), connection lost then recovered with
// GetReceiptInfo, connection lost with no receipt (uncertain). Then USB: two
// pseudo-terminals stand in for COM ports (python3 relays one of them to the
// fake PAX, the other stays silent); the bridge finds the PAX by itself, reads
// the panel's config file with a plain token and takes a payment over it.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const pwsh = process.env.PWSH || (spawnSync("pwsh", ["-v"]).status === 0 ? "pwsh" : "");
if (!pwsh) {
  console.log("pax bridge: skipped (set PWSH to a PowerShell 7 binary)");
  process.exit(0);
}

const TOKEN = "test-bridge-token-0123456789abcdef";
const scenarios = [];
const log = [];

// ---- fake PAX ---------------------------------------------------------------
let paxMode = "approve";
const receipts = new Map(); // ecrRequestId -> approved answer, for GetReceiptInfo
let handshakes = 0;

const approvedParams = (amount, id) => ({
  amount, approvalCode: "123456", invoiceNumber: "000777", pan: "4731XXXXXXXX9838", rrn: "601234567890",
  responseCode: "0000", ecrRequestId: id, terminalId: "TEST0001", receipt: "slip",
});

const pax = net.createServer((socket) => {
  let buffer = Buffer.alloc(0);
  let pending = null;
  const send = (message) => socket.write(Buffer.concat([Buffer.from(JSON.stringify(message)), Buffer.from([0])]));
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    let end;
    while ((end = buffer.indexOf(0)) >= 0) {
      const frame = buffer.subarray(0, end);
      buffer = buffer.subarray(end + 1);
      if (frame.length === 0) continue; // the handshake's leading 0x00
      const message = JSON.parse(frame.toString("utf8"));
      log.push(message);
      const { method, params = {} } = message;
      if (method === "PingDevice") {
        handshakes += 1;
        send({ method, step: 0, params: { code: "00", responseCode: "0000" }, error: false, errorDescription: "" });
      } else if (method === "ServiceMessage" && params.msgType === "identify") {
        send({ method, step: 0, params: { msgType: "identify", result: "true", vendor: "PAX", model: "A930" }, error: false, errorDescription: "" });
      } else if (method === "ServiceMessage" && params.msgType === "getMerchantList") {
        send({ method, step: 0, params: { msgType: "getMerchantList", 1: "ФОП ТЕСТ Оплата", 5: "ФОП ТЕСТ Повернення" }, error: false, errorDescription: "" });
      } else if (method === "ServiceMessage" && params.msgType === "getLastStatMsgCode") {
        send({ method, step: 0, params: { msgType: "getLastStatMsgCode", LastStatMsgCode: "0" }, error: false, errorDescription: "" });
      } else if (method === "ServiceMessage" && params.msgType === "interrupt") {
        send({ method, step: 0, params: { msgType: "interruptTransmitted" }, error: false, errorDescription: "" });
        if (pending) {
          clearTimeout(pending.timer);
          send({ method: "Purchase", step: 0, params: { responseCode: "1001" }, error: true, errorDescription: "Oперація скасов." });
          pending = null;
        }
      } else if (method === "Purchase") {
        assert.match(params.amount, /^\d+\.\d{2}$/);
        assert.equal(params.merchantId, "1", "the terminal has no merchant 0: its «Оплата» merchant");
        assert.match(params.ecrRequestId, /^[0-9A-Z]{8,50}$/);
        if (paxMode === "approve") {
          setTimeout(() => send({ method, step: 0, params: approvedParams(params.amount, params.ecrRequestId), error: false, errorDescription: "" }), 300);
        } else if (paxMode === "decline") {
          setTimeout(() => send({ method, step: 0, params: { responseCode: "0005", ecrRequestId: params.ecrRequestId }, error: true, errorDescription: "ВІДХИЛЕНО" }), 300);
        } else if (paxMode === "hold") {
          pending = { timer: setTimeout(() => {}, 60_000) };
        } else if (paxMode === "drop-approved") {
          receipts.set(params.ecrRequestId, approvedParams(params.amount, params.ecrRequestId));
          setTimeout(() => socket.destroy(), 200);
        } else if (paxMode === "drop-unknown") {
          setTimeout(() => socket.destroy(), 200);
        }
      } else if (method === "Refund") {
        assert.match(params.amount, /^\d+\.\d{2}$/);
        assert.equal(params.merchantId, "5", "refunds go to the terminal's «Повернення» merchant");
        assert.equal(params.rrn, "601234567890");
        send({ method, step: 0, params: { ...approvedParams(params.amount, params.ecrRequestId), rrn: "601234567999" }, error: false, errorDescription: "" });
      } else if (method === "PrintHTML") {
        assert.match(params.html, /^<html><body>.*<\/body><\/html>$/s);
        printed.push(params.html);
        send({ method, step: 0, params: { responseCode: "0000" }, error: false, errorDescription: "" });
      } else if (method === "GetReceiptInfo") {
        const found = receipts.get(params.ecrRequestId);
        if (found) send({ method, step: 0, params: found, error: false, errorDescription: "" });
        else send({ method, step: 0, params: { responseCode: "1000" }, error: true, errorDescription: "Чек не знайдено" });
      }
    }
  });
});

// ---- fake site --------------------------------------------------------------
let queue = [];
let prints = [];
const printed = [];
const printResults = new Map();
const results = new Map();
const cancelIds = new Set();
let lastTerminal = null;

const site = http.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const reply = (status, data) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(data));
    };
    if (request.headers.authorization !== `Bearer ${TOKEN}`) return reply(401, { ok: false });
    const data = JSON.parse(body);
    if (data.op === "poll") {
      lastTerminal = data.terminal;
      if (data.activeId) return reply(200, { ok: true, cancel: cancelIds.has(data.activeId) });
      const next = queue.shift();
      if (next) return reply(200, { ok: true, payment: next });
      const print = prints.shift();
      return reply(200, print ? { ok: true, print } : { ok: true });
    }
    if (data.op === "printed") {
      printResults.set(data.id, data);
      return reply(200, { ok: true });
    }
    if (data.op === "result") {
      results.set(data.id, data.result);
      return reply(200, { ok: true });
    }
    reply(400, { ok: false });
  });
});

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const paxPort = await listen(pax);
const sitePort = await listen(site);

const dirs = [];
const children = [];
let output = "";
const startBridge = (configName, config, env = {}) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pax-bridge-"));
  dirs.push(dir);
  copyFileSync(new URL("../public/downloads/partson-pax-bridge.ps1", import.meta.url), path.join(dir, "partson-pax-bridge.ps1"));
  writeFileSync(path.join(dir, configName), JSON.stringify(config));
  const child = spawn(pwsh, ["-NoProfile", "-File", path.join(dir, "partson-pax-bridge.ps1")], { cwd: dir, env: { ...process.env, ...env } });
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  children.push(child);
  return { dir, child };
};
let bridge = startBridge("partson-pax-bridge.json", {
  site: `http://127.0.0.1:${sitePort}`, terminalIp: "127.0.0.1", terminalPort: paxPort, merchantId: "0", token: `plain:${TOKEN}`,
});

// Two pseudo-terminals as COM ports: the first is silent, the second relays
// bytes to the fake PAX over one TCP connection.
const RELAY = `
import os, pty, select, socket, sys, json
silent_m, silent_s = pty.openpty()
pax_m, pax_s = pty.openpty()
for fd in (silent_m, silent_s, pax_m, pax_s):
    os.set_inheritable(fd, False)
import tty
for fd in (silent_s, pax_s):
    tty.setraw(fd)
sock = socket.create_connection(("127.0.0.1", int(sys.argv[1])))
print(json.dumps([os.ttyname(silent_s), os.ttyname(pax_s)]), flush=True)
while True:
    ready, _, _ = select.select([silent_m, pax_m, sock, sys.stdin], [], [])
    if silent_m in ready:
        os.read(silent_m, 4096)
    if pax_m in ready:
        sock.sendall(os.read(pax_m, 4096))
    if sock in ready:
        data = sock.recv(4096)
        if not data:
            break
        os.write(pax_m, data)
    if sys.stdin in ready and not os.read(0, 1):
        break
`;

const waitFor = async (check, ms, label) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timeout: ${label}\n${output}`);
};

try {
  await waitFor(() => lastTerminal?.connected, 20_000, "bridge connects to PAX");
  assert.equal(lastTerminal.model, "A930");
  assert.ok(handshakes >= 1);
  const handshakeIndex = log.findIndex((message) => message.method === "PingDevice");
  assert.ok(handshakeIndex >= 0);

  const run = async (mode, id, extra = () => {}) => {
    paxMode = mode;
    queue.push({ id, amount: "412.00", invoiceNumber: "00РТ-000001" });
    extra(id);
    return waitFor(() => results.get(id), 60_000, `${mode} result`);
  };

  let result = await run("approve", "PZTESTAPPROVE01");
  assert.equal(result.approved, true);
  assert.equal(result.rrn, "601234567890");
  assert.equal(result.approvalCode, "123456");
  assert.equal(result.cardMask, "9838");
  assert.equal(result.receiptNumber, "000777");
  scenarios.push("approved");

  result = await run("decline", "PZTESTDECLINE01");
  assert.equal(result.approved, false);
  assert.ok(!result.uncertain);
  assert.equal(result.responseCode, "0005");
  scenarios.push("declined");

  result = await run("hold", "PZTESTCANCEL001", (id) => setTimeout(() => cancelIds.add(id), 1500));
  assert.equal(result.approved, false);
  assert.ok(!result.uncertain);
  assert.equal(result.responseCode, "1001");
  assert.ok(log.some((message) => message.params?.msgType === "interrupt"));
  scenarios.push("cancelled (interrupt)");

  result = await run("drop-approved", "PZTESTRECOVER01");
  assert.equal(result.approved, true, "recovered via GetReceiptInfo");
  assert.equal(result.rrn, "601234567890");
  assert.ok(log.some((message) => message.method === "GetReceiptInfo" && message.params.ecrRequestId === "PZTESTRECOVER01"));
  scenarios.push("lost connection → recovered");

  result = await run("drop-unknown", "PZTESTUNKNOWN01");
  assert.equal(result.approved, false);
  assert.equal(result.uncertain, true, "no receipt → uncertain, never a retry");
  assert.equal(log.filter((message) => message.method === "Purchase" && message.params.ecrRequestId === "PZTESTUNKNOWN01").length, 1);
  scenarios.push("lost connection, no receipt → uncertain");

  queue.push({ id: "PRTESTREFUND01", kind: "refund", amount: "206.00", invoiceNumber: "00РТ-000001", rrn: "601234567890" });
  result = await waitFor(() => results.get("PRTESTREFUND01"), 60_000, "refund result");
  assert.equal(result.approved, true);
  assert.equal(result.rrn, "601234567999");
  assert.equal(log.filter((message) => message.method === "Purchase" && message.params.ecrRequestId === "PRTESTREFUND01").length, 0, "a refund never runs a purchase");
  scenarios.push("refund");

  prints.push({ id: "PPTESTPRINT01", html: "<html><body><p align=\"center\"><b>Чек</b><p>Фільтр оливи 1 × 206.00</body></html>" });
  const print = await waitFor(() => printResults.get("PPTESTPRINT01"), 30_000, "print result");
  assert.equal(print.ok, true);
  assert.match(printed.at(-1), /Фільтр оливи/);
  scenarios.push("print receipt");

  bridge.child.kill();
  await new Promise((resolve) => bridge.child.once("exit", resolve));

  // ---- USB: auto-detected COM port, config file downloaded from the panel ----
  const relay = spawn("python3", ["-c", RELAY, String(paxPort)], { stdio: ["pipe", "pipe", "inherit"] });
  children.push(relay);
  const ports = await new Promise((resolve, reject) => {
    relay.stdout.once("data", (chunk) => resolve(JSON.parse(chunk.toString())));
    relay.once("exit", () => reject(new Error("pty relay failed")));
  });
  lastTerminal = null;
  const pingsBefore = log.filter((message) => message.method === "PingDevice").length;
  // Browsers rename a repeated download: «partson-pax-bridge (1).json».
  bridge = startBridge("partson-pax-bridge (1).json", { site: `http://127.0.0.1:${sitePort}`, connection: "auto", merchantId: "0", token: `plain:${TOKEN}` }, { PARTSON_PAX_PORTS: ports.join(";"), PARTSON_PAX_NETWORKS: "none" });
  await waitFor(() => lastTerminal?.connected, 40_000, "bridge finds the PAX on USB");
  assert.equal(lastTerminal.connection, "usb");
  assert.equal(lastTerminal.address, `${ports[1]} (USB)`, "the silent port is skipped");
  assert.ok(log.filter((message) => message.method === "PingDevice").length > pingsBefore);
  result = await run("approve", "PZTESTUSB000001");
  assert.equal(result.approved, true);
  assert.equal(result.rrn, "601234567890");
  result = await run("hold", "PZTESTUSBCANCEL", (id) => setTimeout(() => cancelIds.add(id), 1500));
  assert.equal(result.responseCode, "1001");
  const saved = JSON.parse(readFileSync(path.join(bridge.dir, "partson-pax-bridge.json"), "utf8"));
  assert.equal(saved.lastComPort, ports[1], "the found port is remembered");
  assert.ok(!existsSync(path.join(bridge.dir, "partson-pax-bridge (1).json")), "the downloaded file is taken over");
  scenarios.push("USB auto-detect + payment + cancel");

  // Every Purchase was sent exactly once.
  const purchases = log.filter((message) => message.method === "Purchase").map((message) => message.params.ecrRequestId);
  assert.equal(new Set(purchases).size, purchases.length);
  console.log(`pax bridge: ok (${scenarios.join(", ")})`);
} finally {
  for (const child of children) child.kill();
  pax.close();
  site.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
