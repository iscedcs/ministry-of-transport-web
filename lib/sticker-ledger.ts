import "server-only";
import { db } from "@/lib/db";

/**
 * The sticker ledger — one row each time a sticker is bound to, or taken off, a
 * vehicle or vessel. The monthly sticker-usage report counts these rows.
 *
 * Every place that binds a sticker records here. The services bind in two ways
 * (a pre-imported pool for TRACAS and maritime; a scanned code written onto the
 * vehicle for the rest), so callers describe what changed and this file turns
 * it into rows.
 */

export const STICKER_SERVICES = [
  "TRACAS",
  "MASS_TRANSIT",
  "CVR",
  "RTEAN",
  "TOWING",
  "LOGISTICS",
  "MARITIME",
] as const;
export type StickerService = (typeof STICKER_SERVICES)[number];

export const STICKER_SERVICE_LABELS: Record<StickerService, string> = {
  TRACAS: "TRACAS",
  MASS_TRANSIT: "Mass transit / parks",
  CVR: "Commercial vehicles",
  RTEAN: "RTEAN",
  TOWING: "Towing vans",
  LOGISTICS: "Logistics",
  MARITIME: "Maritime",
};

export type StickerAction = "ASSIGNED" | "REMOVED";

export interface StickerEvent {
  service: StickerService;
  action: StickerAction;
  stickerCode: string;
  recordId: string;
  actorUserId?: string | null;
}

/** Either the shared client or a transaction handle. */
type LedgerClient = Pick<typeof db, "stickerAssignment">;

/** A real, comparable code: trimmed, upper-cased, or null when blank. */
export function cleanStickerCode(v: string | null | undefined): string | null {
  const s = (v ?? "").trim().toUpperCase();
  return s || null;
}

/**
 * The events that turn `before` into `after` on one record: nothing when the
 * code did not change, a removal when one was there, an assignment when one is
 * now there (a swap is both).
 */
export function stickerChange(
  service: StickerService,
  recordId: string,
  before: string | null | undefined,
  after: string | null | undefined,
  actorUserId?: string | null,
): StickerEvent[] {
  const b = cleanStickerCode(before);
  const a = cleanStickerCode(after);
  if (b === a) return [];
  const events: StickerEvent[] = [];
  if (b) events.push({ service, action: "REMOVED", stickerCode: b, recordId, actorUserId });
  if (a) events.push({ service, action: "ASSIGNED", stickerCode: a, recordId, actorUserId });
  return events;
}

/**
 * Taking a sticker off a record and putting the very same sticker back (saving
 * a form unchanged, re-picking the same one) is not usage: drop both rows so
 * the month's count does not move.
 */
export function cancelOutRebinds(events: StickerEvent[]): StickerEvent[] {
  const same = (x: StickerEvent, y: StickerEvent) =>
    x.service === y.service &&
    x.recordId === y.recordId &&
    (cleanStickerCode(x.stickerCode) ?? x.stickerCode) ===
      (cleanStickerCode(y.stickerCode) ?? y.stickerCode);
  const dropped = new Set<StickerEvent>();
  for (const add of events) {
    if (add.action !== "ASSIGNED") continue;
    const take = events.find(
      (e) => e.action === "REMOVED" && !dropped.has(e) && same(e, add),
    );
    if (take) {
      dropped.add(take);
      dropped.add(add);
    }
  }
  return events.filter((e) => !dropped.has(e));
}

/**
 * Write events with the given client. Use this INSIDE a transaction, so the
 * ledger row commits or rolls back together with the sticker it describes.
 */
export async function recordStickerEvents(
  client: LedgerClient,
  events: StickerEvent[],
): Promise<void> {
  const net = cancelOutRebinds(events);
  if (net.length === 0) return;
  await client.stickerAssignment.createMany({
    data: net.map((e) => ({
      service: e.service,
      action: e.action,
      stickerCode: cleanStickerCode(e.stickerCode) ?? e.stickerCode,
      recordId: e.recordId,
      actorUserId: e.actorUserId ?? null,
    })),
  });
}

/**
 * Write events from code that is not in a transaction. A failure here is logged
 * and swallowed: the sticker is already bound, and telling the user it failed
 * would be wrong.
 */
export async function logStickerEvents(events: StickerEvent[]): Promise<void> {
  try {
    await recordStickerEvents(db, events);
  } catch (err) {
    console.error("sticker ledger write failed:", err);
  }
}
