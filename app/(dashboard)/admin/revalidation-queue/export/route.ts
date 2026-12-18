import type { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/auth";
import { REGISTER_EXPORT_ROLES } from "@/lib/export-roles";
import { findStatusTab, queueWhere } from "@/lib/revalidation-queue-filter";
import { recordAudit } from "@/lib/audit";
import { buildWorkbook, lagosDateStamp, xlsxResponse, type ExportColumn } from "@/lib/xlsx-export";
import { MAX_EXPORT_ROWS } from "@/lib/query-limits";
import { APPLICATION_STATUS_OPTIONS } from "@/lib/utils/labels";

/**
 * GET /admin/revalidation-queue/export — the revalidation queue as an Excel
 * file. Takes the same `q`, `status` (tab) and `lga` the queue does, so the
 * "Approved" tab downloads every approved park, whole.
 */
export async function GET(request: NextRequest) {
  const authz = await authorize(REGISTER_EXPORT_ROLES);
  if (!authz.ok) {
    return new Response(authz.error, { status: authz.error.startsWith("You must") ? 401 : 403 });
  }

  const params = request.nextUrl.searchParams;
  const q = params.get("q")?.slice(0, 100) ?? "";
  const status = params.get("status")?.slice(0, 50) ?? "";
  const lga = params.get("lga")?.slice(0, 100) ?? "";

  const applications = await db.revalidationApplication.findMany({
    where: queueWhere({ q, status, lga }),
    orderBy: { createdAt: "desc" },
    take: MAX_EXPORT_ROWS + 1,
    select: {
      revalidationNumber: true,
      parkName: true,
      ownerName: true,
      asinNumber: true,
      phoneNumber: true,
      emailAddress: true,
      serviceCategory: true,
      facilityType: true,
      physicalLocation: true,
      townCommunity: true,
      lga: true,
      status: true,
      createdAt: true,
      approvedAt: true,
      approvalType: true,
      validUntil: true,
      monthlyFeeAmount: true,
      previousMonthlyFeeAmount: true,
      effectiveFrom: true,
    },
  });
  const truncated = applications.length > MAX_EXPORT_ROWS;
  const rows = applications.slice(0, MAX_EXPORT_ROWS);
  type Row = (typeof rows)[number];

  const statusLabels = new Map(APPLICATION_STATUS_OPTIONS.map((o) => [o.value, o.label]));
  const category = (c: string | null) =>
    c === "MASS_TRANSIT" ? "Mass transit" : c === "MOTOR_PARK" ? "Motor park" : "Not yet classified";

  const columns: ExportColumn<Row>[] = [
    { header: "S/N", width: 6, kind: "number", value: (_r, i) => i + 1 },
    { header: "Revalidation no.", width: 20, value: (r) => r.revalidationNumber },
    { header: "Park / facility name", width: 34, value: (r) => r.parkName },
    { header: "Type", width: 16, value: (r) => category(r.serviceCategory) },
    { header: "Facility type", width: 14, value: (r) => r.facilityType },
    { header: "Owner / applicant", width: 26, value: (r) => r.ownerName },
    { header: "ASIN", width: 18, value: (r) => r.asinNumber },
    { header: "Phone", width: 16, value: (r) => r.phoneNumber },
    { header: "Email", width: 28, value: (r) => r.emailAddress },
    { header: "Location", width: 30, value: (r) => r.physicalLocation },
    { header: "Town / community", width: 16, value: (r) => r.townCommunity },
    { header: "LGA", width: 16, value: (r) => r.lga },
    { header: "Status", width: 24, value: (r) => statusLabels.get(String(r.status)) ?? String(r.status) },
    { header: "Submitted on", width: 14, kind: "date", value: (r) => r.createdAt },
    { header: "Approved on", width: 14, kind: "date", value: (r) => r.approvedAt },
    {
      header: "Approval type",
      width: 14,
      value: (r) =>
        r.approvalType === "TEMPORAL" ? "Temporary" : r.approvalType === "PERMANENT" ? "Permanent" : null,
    },
    { header: "Valid until", width: 14, kind: "date", value: (r) => r.validUntil },
    { header: "Monthly fee", width: 16, kind: "naira", value: (r) => r.monthlyFeeAmount },
    { header: "Previous monthly fee", width: 18, kind: "naira", value: (r) => r.previousMonthlyFeeAmount },
    { header: "Fee effective from", width: 16, kind: "date", value: (r) => r.effectiveFrom },
  ];

  const tab = findStatusTab(status);
  const subtitle = ["Revalidation applications"]
    .concat(tab ? [`Tab: ${tab.label}`] : [])
    .concat(lga ? [`LGA: ${lga}`] : [])
    .concat(q ? [`Search: ${q}`] : [])
    .join("  ·  ");

  const file = await buildWorkbook({
    sheetName: "Revalidations",
    title: "Anambra State Ministry of Transport — Revalidation Register",
    subtitle,
    columns,
    rows,
    truncatedAt: truncated ? MAX_EXPORT_ROWS : undefined,
  });

  await recordAudit({
    action: "DATA_EXPORTED",
    entityType: "REVALIDATION_APPLICATIONS",
    entityId: "revalidation-queue",
    changeDescription: `Downloaded the revalidation queue (${rows.length} record${rows.length === 1 ? "" : "s"})${
      tab ? ` on the ${tab.label} tab` : ""
    }${lga ? ` for LGA ${lga}` : ""}${q ? ` matching "${q}"` : ""}`,
  });

  return xlsxResponse(file, `revalidations-${lagosDateStamp()}${tab ? `-${tab.value.toLowerCase()}` : ""}.xlsx`);
}
