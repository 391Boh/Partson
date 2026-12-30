import { NextRequest, NextResponse } from "next/server";

import { checkRateLimit } from "app/api/_lib/rateLimit";
import { ShiftError } from "app/lib/shift-server";
import { bridgePoll, bridgePrinted, bridgeReport, getTerminalStatus, verifyBridgeToken, type TerminalInfo } from "app/lib/shift-terminal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The PAX bridge on the shop PC (public/downloads/partson-pax-bridge.ps1).
// Auth: its own token from «Підключити термінал» in /admin/zmina, not an admin
// login. poll: heartbeat + long poll (≤20 s) for the next payment; with
// activeId it only answers whether to interrupt. result: the terminal answer.

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

const readTerminal = (value: unknown): TerminalInfo => {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    connected: raw.connected === true,
    vendor: text(raw.vendor, 40),
    model: text(raw.model, 40),
    address: text(raw.address, 64),
    connection: raw.connection === "usb" ? "usb" : raw.connection === "wifi" ? "wifi" : undefined,
    error: text(raw.error, 200),
    version: text(raw.version, 20),
  };
};

const LONG_POLL_MS = 20_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function POST(request: NextRequest) {
  const rate = checkRateLimit({ req: request, key: "shift-bridge", limit: 300, windowMs: 60_000 });
  if (!rate.ok) return json({ ok: false, error: "rate" }, 429);
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!(await verifyBridgeToken(token))) return json({ ok: false, error: "Невірний токен моста" }, 401);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "bad json" }, 400);
  }

  try {
    if (body.op === "poll") {
      const terminal = readTerminal(body.terminal);
      const activeId = text(body.activeId, 60);
      let answer = await bridgePoll(terminal, activeId);
      // Long poll: wait for a payment without rewriting the state file.
      if (!activeId && body.wait !== false && terminal.connected && !("payment" in answer)) {
        const until = Date.now() + LONG_POLL_MS;
        while (Date.now() < until && !request.signal.aborted) {
          await sleep(500);
          const status = await getTerminalStatus();
          if (status.active?.status === "queued" || status.printQueued) {
            answer = await bridgePoll(terminal, "");
            break;
          }
        }
      }
      return json({ ok: true, ...answer });
    }
    if (body.op === "result") {
      const id = text(body.id, 60);
      if (!/^[0-9A-Z]{8,50}$/.test(id)) return json({ ok: false, error: "bad id" }, 400);
      const result = body.result && typeof body.result === "object" ? (body.result as Record<string, unknown>) : {};
      await bridgeReport(id, {
        approved: result.approved === true,
        uncertain: result.uncertain === true,
        responseCode: text(result.responseCode, 8),
        approvalCode: text(result.approvalCode, 12),
        rrn: text(result.rrn, 24),
        receiptNumber: text(result.receiptNumber, 24),
        // Only the last 4 digits of the card number are ever kept.
        cardMask: text(result.cardMask, 32).replace(/\D/g, "").slice(-4),
        amount: text(result.amount, 16),
        message: text(result.message, 200),
      });
      return json({ ok: true });
    }
    if (body.op === "printed") {
      const id = text(body.id, 60);
      if (!/^[0-9A-Z]{8,50}$/.test(id)) return json({ ok: false, error: "bad id" }, 400);
      await bridgePrinted(id, body.ok === true, text(body.message, 200));
      return json({ ok: true });
    }
    return json({ ok: false, error: "unknown op" }, 400);
  } catch (error) {
    if (error instanceof ShiftError) return json({ ok: false, error: error.message }, error.status);
    console.error("[shift-bridge]", error instanceof Error ? error.message : error);
    return json({ ok: false, error: "server" }, 500);
  }
}
