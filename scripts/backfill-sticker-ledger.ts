import "dotenv/config";
import { db } from "../lib/db";

/**
 * Seed the sticker ledger (StickerAssignment) from stickers that were bound
 * BEFORE the ledger existed.
 *
 * Only the two sticker pools — TRACAS and maritime — kept a date (`assignedAt`),
 * so only those can be rebuilt. For the other services (mass transit, commercial
 * vehicles, towing, logistics) the scanned code sits on the vehicle with no date
 * at all; they are NOT guessed at. The monthly report shows them as "assigned
 * before monthly tracking began".
 *
 * A pooled sticker that is bound but has no assignedAt is left out for the same
 * reason (the report counts it as "before tracking" too).
 *
 *   npx tsx scripts/backfill-sticker-ledger.ts            # dry run
 *   npx tsx scripts/backfill-sticker-ledger.ts --apply    # write the rows
 *
 * SAFE TO RE-RUN. A sticker that already has a ledger row for that vehicle is
 * skipped, so running it twice, or after live tracking began, adds nothing.
 */

const APPLY = process.argv.includes("--apply");

type Pool = {
  service: "TRACAS" | "MARITIME";
  rows: {
    stickerCode: string | null;
    stickerUrl: string;
    recordId: string | null;
    assignedAt: Date | null;
  }[];
};

async function main() {
  const [tracas, boats] = await Promise.all([
    db.tracasSticker.findMany({
      where: { isAssigned: true, assignedVehicleId: { not: null } },
      select: {
        stickerCode: true,
        stickerUrl: true,
        assignedVehicleId: true,
        assignedAt: true,
      },
    }),
    db.boatSticker.findMany({
      where: { isAssigned: true, assignedBoatId: { not: null } },
      select: {
        stickerCode: true,
        stickerUrl: true,
        assignedBoatId: true,
        assignedAt: true,
      },
    }),
  ]);

  const pools: Pool[] = [
    {
      service: "TRACAS",
      rows: tracas.map((r) => ({
        stickerCode: r.stickerCode,
        stickerUrl: r.stickerUrl,
        recordId: r.assignedVehicleId,
        assignedAt: r.assignedAt,
      })),
    },
    {
      service: "MARITIME",
      rows: boats.map((r) => ({
        stickerCode: r.stickerCode,
        stickerUrl: r.stickerUrl,
        recordId: r.assignedBoatId,
        assignedAt: r.assignedAt,
      })),
    },
  ];

  let toWrite = 0;
  let already = 0;
  let undated = 0;

  for (const pool of pools) {
    const have = await db.stickerAssignment.findMany({
      where: { service: pool.service, action: "ASSIGNED" },
      select: { recordId: true, stickerCode: true },
    });
    const seen = new Set(have.map((h) => `${h.recordId}|${h.stickerCode}`));

    const data = [];
    for (const r of pool.rows) {
      if (!r.recordId) continue;
      if (!r.assignedAt) {
        undated++;
        continue;
      }
      const code = (r.stickerCode ?? r.stickerUrl).trim().toUpperCase();
      if (seen.has(`${r.recordId}|${code}`)) {
        already++;
        continue;
      }
      data.push({
        service: pool.service,
        action: "ASSIGNED",
        stickerCode: code,
        recordId: r.recordId,
        occurredAt: r.assignedAt,
        backfilled: true,
      });
    }

    console.log(
      `${pool.service}: ${pool.rows.length} bound, ${data.length} to add`,
    );
    toWrite += data.length;
    if (APPLY && data.length > 0) {
      await db.stickerAssignment.createMany({ data });
    }
  }

  console.log(
    `\n${toWrite} row(s) ${APPLY ? "written" : "would be written"}; ` +
      `${already} already in the ledger; ${undated} bound without a date (left out).`,
  );
  if (!APPLY) console.log("Dry run — re-run with --apply to write them.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect?.());
