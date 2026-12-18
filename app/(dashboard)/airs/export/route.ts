import type { NextRequest } from "next/server";
import { authorize } from "@/lib/auth";
import { AIRS_PAGE_ROLES } from "@/lib/airs-roles";
import { APPROVED_PARK_COLUMNS, getApprovedParkRegister } from "@/lib/airs-register";
import { recordAudit } from "@/lib/audit";
import { buildWorkbook, lagosDateStamp, xlsxResponse } from "@/lib/xlsx-export";
import { MAX_EXPORT_ROWS } from "@/lib/query-limits";

/**
 * GET /airs/export — the approved motor parks as an Excel file.
 *
 * Takes the same `q` and `lga` the page does, so "Download" gives exactly what
 * is on screen, whole (not just the visible page).
 */
export async function GET(request: NextRequest) {
  const authz = await authorize(AIRS_PAGE_ROLES);
  if (!authz.ok) {
    return new Response(authz.error, { status: authz.error.startsWith("You must") ? 401 : 403 });
  }

  const q = request.nextUrl.searchParams.get("q")?.slice(0, 100) ?? "";
  const lga = request.nextUrl.searchParams.get("lga")?.slice(0, 100) ?? "";

  const { rows, truncated } = await getApprovedParkRegister({ q, lga });

  const subtitleParts = ["Approved motor parks, Anambra State"];
  if (lga) subtitleParts.push(`LGA: ${lga}`);
  if (q) subtitleParts.push(`Search: ${q}`);

  const file = await buildWorkbook({
    sheetName: "Approved motor parks",
    title: "Anambra State Ministry of Transport — Approved Motor Parks",
    subtitle: subtitleParts.join("  ·  "),
    columns: APPROVED_PARK_COLUMNS,
    rows,
    truncatedAt: truncated ? MAX_EXPORT_ROWS : undefined,
  });

  // Names and phone numbers leave the platform in this file, so who took it,
  // when, and how much, is on the record. The details themselves are not.
  await recordAudit({
    action: "DATA_EXPORTED",
    entityType: "APPROVED_MOTOR_PARKS",
    entityId: "airs-register",
    changeDescription: `Downloaded the approved motor parks register (${rows.length} record${rows.length === 1 ? "" : "s"})${
      q || lga ? ` filtered by ${[q && `"${q}"`, lga && `LGA ${lga}`].filter(Boolean).join(", ")}` : ""
    }`,
  });

  return xlsxResponse(file, `approved-motor-parks-${lagosDateStamp()}.xlsx`);
}
