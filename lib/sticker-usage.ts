import "server-only";
import { db } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { hasSticker } from "@/lib/system-admin-stats";
import {
  STICKER_SERVICES,
  STICKER_SERVICE_LABELS,
  type StickerService,
} from "@/lib/sticker-ledger";

/**
 * Monthly sticker usage — how many stickers were bound each month, per service.
 *
 * Counted from the sticker ledger (StickerAssignment), grouped by calendar
 * month in Lagos time so an evening assignment on the last day of a month does
 * not slide into the next one.
 *
 * "Assigned" counts stickers put on a vehicle or vessel that month; "removed"
 * counts ones taken off. Stickers bound before the ledger existed have a date
 * only in the TRACAS and maritime pools (rebuilt by
 * scripts/backfill-sticker-ledger.ts); the other services never stored one, so
 * those are reported separately as "before tracking began" rather than guessed
 * into a month.
 */

/** Who may open the report. */
export const STICKER_USAGE_ROLES = [
  "SYSTEM_ADMIN",
  "ADMIN",
  "COMMISSIONER",
  "PERMANENT_SECRETARY",
] as const;

export interface StickerUsageMonth {
  /** "2026-11" */
  month: string;
  /** "November 2026" */
  label: string;
  assigned: number;
  removed: number;
  byService: Record<StickerService, number>;
}

export interface StickerUsageReport {
  services: { key: StickerService; label: string }[];
  /** Newest first; months with no activity inside the range are included as 0. */
  months: StickerUsageMonth[];
  thisMonth: StickerUsageMonth;
  lastMonth: StickerUsageMonth;
  /** Total assigned across the ledger's whole life. */
  assignedAllTime: number;
  /** Stickers on records now, with no dated ledger entry behind them. */
  beforeTracking: { key: StickerService; label: string; count: number }[];
  /** First month the ledger has data for, "2026-03", or null when empty. */
  trackingSince: string | null;
}

const TZ = "Africa/Lagos";

const monthKey = (d: Date) => {
  // The calendar month in Lagos, not UTC.
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")!.value;
  const m = parts.find((p) => p.type === "month")!.value;
  return `${y}-${m}`;
};

const monthLabel = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
};

/** The month key `n` months after `key`. */
const addMonths = (key: string, n: number) => {
  const [y, m] = key.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};

const emptyByService = () =>
  Object.fromEntries(STICKER_SERVICES.map((s) => [s, 0])) as Record<
    StickerService,
    number
  >;

export async function getStickerUsage(
  opts: { maxMonths?: number } = {},
): Promise<StickerUsageReport | null> {
  const session = await getSession();
  if (!session || !(STICKER_USAGE_ROLES as readonly string[]).includes(session.role)) {
    return null;
  }
  const maxMonths = opts.maxMonths ?? 12;

  const [rows, current] = await Promise.all([
    db.$queryRaw<
      { month: string; service: string; action: string; n: number }[]
    >`
      SELECT to_char(("occurredAt" AT TIME ZONE 'Africa/Lagos'), 'YYYY-MM') AS month,
             "service", "action", COUNT(*)::int AS n
      FROM "StickerAssignment"
      GROUP BY 1, 2, 3`,
    Promise.all([
      db.tracasSticker.count({ where: { assignedVehicleId: { not: null } } }),
      db.vehicle.count({ where: { removedAt: null, ...hasSticker } }),
      db.cvrVehicle.count({ where: hasSticker }),
      db.rteanVehicle.count({ where: hasSticker }),
      db.towingVan.count({ where: hasSticker }),
      db.logisticsVehicle.count({ where: hasSticker }),
      db.boatSticker.count({ where: { assignedBoatId: { not: null } } }),
    ]),
  ]);

  const nowKey = monthKey(new Date());
  const isService = (s: string): s is StickerService =>
    (STICKER_SERVICES as readonly string[]).includes(s);

  const byMonth = new Map<string, StickerUsageMonth>();
  const ensure = (key: string) => {
    let m = byMonth.get(key);
    if (!m) {
      m = {
        month: key,
        label: monthLabel(key),
        assigned: 0,
        removed: 0,
        byService: emptyByService(),
      };
      byMonth.set(key, m);
    }
    return m;
  };

  const netByService = emptyByService();
  let assignedAllTime = 0;
  let first: string | null = null;

  for (const r of rows) {
    if (!isService(r.service)) continue;
    const m = ensure(r.month);
    if (r.action === "ASSIGNED") {
      m.assigned += r.n;
      m.byService[r.service] += r.n;
      netByService[r.service] += r.n;
      assignedAllTime += r.n;
    } else if (r.action === "REMOVED") {
      m.removed += r.n;
      netByService[r.service] -= r.n;
    }
    if (!first || r.month < first) first = r.month;
  }

  // Every month from the first with data (capped) to now, empty ones as 0.
  const earliestShown = addMonths(nowKey, -(maxMonths - 1));
  const start = !first ? nowKey : first > earliestShown ? first : earliestShown;
  const months: StickerUsageMonth[] = [];
  for (let k = nowKey; k >= start; k = addMonths(k, -1)) months.push(ensure(k));

  const [tracas, massTransit, cvr, rtean, towing, logistics, maritime] = current;
  const nowCount: Record<StickerService, number> = {
    TRACAS: tracas,
    MASS_TRANSIT: massTransit,
    CVR: cvr,
    RTEAN: rtean,
    TOWING: towing,
    LOGISTICS: logistics,
    MARITIME: maritime,
  };

  return {
    services: STICKER_SERVICES.map((key) => ({ key, label: STICKER_SERVICE_LABELS[key] })),
    months,
    thisMonth: ensure(nowKey),
    lastMonth: ensure(addMonths(nowKey, -1)),
    assignedAllTime,
    beforeTracking: STICKER_SERVICES.map((key) => ({
      key,
      label: STICKER_SERVICE_LABELS[key],
      count: Math.max(0, nowCount[key] - netByService[key]),
    })).filter((s) => s.count > 0),
    trackingSince: first,
  };
}
