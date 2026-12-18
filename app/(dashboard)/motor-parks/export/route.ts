import type { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { authorize } from "@/lib/auth";
import { REGISTER_EXPORT_ROLES } from "@/lib/export-roles";
import { motorParkSearchFilter } from "@/lib/motor-park-search";
import {
  APPROVED_PARK_COLUMNS,
  PARK_REGISTER_SELECT,
  toRegisterRow,
} from "@/lib/airs-register";
import { recordAudit } from "@/lib/audit";
import { buildWorkbook, lagosDateStamp, xlsxResponse, type ExportColumn } from "@/lib/xlsx-export";
import { MAX_EXPORT_ROWS } from "@/lib/query-limits";
import { APPLICATION_STATUS_OPTIONS } from "@/lib/utils/labels";

/**
 * GET /motor-parks/export — the Motor Parks list as an Excel file.
 *
 * Takes the same `status` and `search` the list does and returns every match,
 * not just the page on screen.
 */
export async function GET(request: NextRequest) {
  const authz = await authorize(REGISTER_EXPORT_ROLES);
  if (!authz.ok) {
    return new Response(authz.error, { status: authz.error.startsWith("You must") ? 401 : 403 });
  }

  const params = request.nextUrl.searchParams;
  const status = params.get("status")?.slice(0, 50) ?? "";
  const search = params.get("search")?.slice(0, 100) ?? "";

  const where: Prisma.MotorParkWhereInput = {};
  if (status && status !== "ALL") {
    // Only a real status: an unknown value would make Prisma throw.
    if (!APPLICATION_STATUS_OPTIONS.some((o) => o.value === status)) {
      return new Response("Unknown status.", { status: 400 });
    }
    where.applicationStatus = status as Prisma.EnumApplicationStatusFilter["equals"];
  }
  const searchFilter = motorParkSearchFilter(search);
  if (searchFilter) where.AND = searchFilter;

  const parks = await db.motorPark.findMany({
    where,
    orderBy: { appliedAt: "desc" },
    take: MAX_EXPORT_ROWS + 1,
    select: PARK_REGISTER_SELECT,
  });
  const truncated = parks.length > MAX_EXPORT_ROWS;
  const rows = parks.slice(0, MAX_EXPORT_ROWS).map(toRegisterRow);

  // The AIRS columns, with "Approval" widened to carry any status, and the
  // dates staff ask about while a park is still in the queue.
  const columns: ExportColumn<(typeof rows)[number]>[] = [
    ...APPROVED_PARK_COLUMNS.map((c) =>
      c.header === "Approval" ? { ...c, header: "Status" } : c,
    ),
    { header: "Applied on", width: 14, kind: "date", value: (r) => r.appliedOn },
    { header: "Permit number", width: 20, value: (r) => r.permitNumber },
  ];

  const statusLabel = APPLICATION_STATUS_OPTIONS.find((o) => o.value === status)?.label;
  const subtitle = ["Motor parks"]
    .concat(statusLabel && status !== "ALL" ? [`Status: ${statusLabel}`] : [])
    .concat(search ? [`Search: ${search}`] : [])
    .join("  ·  ");

  const file = await buildWorkbook({
    sheetName: "Motor parks",
    title: "Anambra State Ministry of Transport — Motor Parks",
    subtitle,
    columns,
    rows,
    truncatedAt: truncated ? MAX_EXPORT_ROWS : undefined,
  });

  await recordAudit({
    action: "DATA_EXPORTED",
    entityType: "MOTOR_PARKS",
    entityId: "motor-parks-list",
    changeDescription: `Downloaded the motor parks list (${rows.length} record${rows.length === 1 ? "" : "s"})${
      status && status !== "ALL" ? ` with status ${status}` : ""
    }${search ? ` matching "${search}"` : ""}`,
  });

  return xlsxResponse(file, `motor-parks-${lagosDateStamp()}.xlsx`);
}
