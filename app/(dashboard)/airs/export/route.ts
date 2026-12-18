import type { NextRequest } from "next/server";
import { authorize } from "@/lib/auth";
import { AIRS_PAGE_ROLES } from "@/lib/airs-roles";
import {
  APPROVED_PARK_COLUMNS,
  getApprovedParkRegister,
  getPayerRegister,
  payerColumns,
} from "@/lib/airs-register";
import { recordAudit } from "@/lib/audit";
import { buildWorkbook, lagosDateStamp, xlsxResponse } from "@/lib/xlsx-export";
import { MAX_EXPORT_ROWS } from "@/lib/query-limits";

/**
 * GET /airs/export — an approved list as an Excel file.
 *
 * `kind` picks the list: motor parks (the default), `mass-transit` companies or
 * `logistics`. Takes the same `q` (and, for parks, `lga`) the page does, so
 * "Download" gives exactly what is on screen, whole (not just the visible page).
 */
export async function GET(request: NextRequest) {
  const authz = await authorize(AIRS_PAGE_ROLES);
  if (!authz.ok) {
    return new Response(authz.error, { status: authz.error.startsWith("You must") ? 401 : 403 });
  }

  const params = request.nextUrl.searchParams;
  const kind = params.get("kind") ?? "";
  const q = params.get("q")?.slice(0, 100) ?? "";
  const lga = params.get("lga")?.slice(0, 100) ?? "";

  if (kind && kind !== "parks" && kind !== "mass-transit" && kind !== "logistics") {
    return new Response("Unknown list.", { status: 400 });
  }

  let file: Buffer;
  let count: number;
  let what: string;
  let entityType: string;
  let fileName: string;
  const filters = [q && `Search: ${q}`];

  if (kind === "mass-transit" || kind === "logistics") {
    const { rows, truncated } = await getPayerRegister(kind, { q });
    const mass = kind === "mass-transit";
    what = mass ? "Approved mass transit companies" : "Approved logistics operators";
    entityType = mass ? "APPROVED_MASS_TRANSIT" : "APPROVED_LOGISTICS";
    fileName = `approved-${kind}-${lagosDateStamp()}.xlsx`;
    count = rows.length;
    file = await buildWorkbook({
      sheetName: what,
      title: `Anambra State Ministry of Transport — ${what}`,
      subtitle: [`${what}, Anambra State`, ...filters].filter(Boolean).join("  ·  "),
      columns: payerColumns(mass ? "Terminals" : "Vehicles", mass),
      rows,
      truncatedAt: truncated ? MAX_EXPORT_ROWS : undefined,
    });
  } else {
    const { rows, truncated } = await getApprovedParkRegister({ q, lga });
    what = "Approved motor parks";
    entityType = "APPROVED_MOTOR_PARKS";
    fileName = `approved-motor-parks-${lagosDateStamp()}.xlsx`;
    count = rows.length;
    filters.push(lga && `LGA: ${lga}`);
    file = await buildWorkbook({
      sheetName: what,
      title: "Anambra State Ministry of Transport — Approved Motor Parks",
      subtitle: [`${what}, Anambra State`, ...filters].filter(Boolean).join("  ·  "),
      columns: APPROVED_PARK_COLUMNS,
      rows,
      truncatedAt: truncated ? MAX_EXPORT_ROWS : undefined,
    });
  }

  // Names and phone numbers leave the platform in this file, so who took it,
  // when, and how much, is on the record. The details themselves are not.
  await recordAudit({
    action: "DATA_EXPORTED",
    entityType,
    entityId: "airs-register",
    changeDescription: `Downloaded the ${what.toLowerCase()} register (${count} record${count === 1 ? "" : "s"})${
      q || lga ? ` filtered by ${[q && `"${q}"`, lga && `LGA ${lga}`].filter(Boolean).join(", ")}` : ""
    }`,
  });

  return xlsxResponse(file, fileName);
}
