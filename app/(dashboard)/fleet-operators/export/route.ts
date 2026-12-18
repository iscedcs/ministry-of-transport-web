import type { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { authorize } from "@/lib/auth";
import { REGISTER_EXPORT_ROLES } from "@/lib/export-roles";
import { massTransitFilter } from "@/lib/mass-transit-filter";
import { recordAudit } from "@/lib/audit";
import { buildWorkbook, lagosDateStamp, xlsxResponse, type ExportColumn } from "@/lib/xlsx-export";
import { MAX_EXPORT_ROWS } from "@/lib/query-limits";
import { APPLICATION_STATUS_OPTIONS } from "@/lib/utils/labels";

/**
 * GET /fleet-operators/export — the mass transit register as an Excel file.
 *
 * Takes the same `status`, `terminalStatus` and `search` the Fleet Operators
 * list does and returns every match, not just the page on screen. One row per
 * company; its terminals are listed in a single cell each.
 */
export async function GET(request: NextRequest) {
  const authz = await authorize(REGISTER_EXPORT_ROLES);
  if (!authz.ok) {
    return new Response(authz.error, { status: authz.error.startsWith("You must") ? 401 : 403 });
  }

  const params = request.nextUrl.searchParams;
  const status = params.get("status")?.slice(0, 50) ?? "";
  const terminalStatus = params.get("terminalStatus")?.slice(0, 50) ?? "";
  const search = params.get("search")?.slice(0, 100) ?? "";

  // Only real statuses: an unknown value would make Prisma throw.
  const known = (v: string) => APPLICATION_STATUS_OPTIONS.some((o) => o.value === v);
  if ((status && status !== "ALL" && !known(status)) || (terminalStatus && !known(terminalStatus))) {
    return new Response("Unknown status.", { status: 400 });
  }

  const companies = await db.massTransitCompany.findMany({
    where: massTransitFilter({ status, terminalStatus, search }),
    orderBy: { appliedAt: "desc" },
    take: MAX_EXPORT_ROWS + 1,
    select: {
      companyName: true,
      cacNumber: true,
      asinNumber: true,
      contactPerson: true,
      contactPhone: true,
      contactEmail: true,
      address: true,
      applicationStatus: true,
      permitStatus: true,
      permitNumber: true,
      permitIssuedAt: true,
      permitExpiresAt: true,
      approvedAt: true,
      appliedAt: true,
      minFleetSize: true,
      currentFleetSize: true,
      monthlyLevyAmount: true,
      assessedFeeAmount: true,
      terminals: {
        orderBy: { terminalNumber: "asc" },
        select: { locationAddress: true, motorPark: { select: { lga: true } } },
      },
      _count: { select: { vehicles: { where: { removedAt: null } } } },
      vehicleSubmissionReqs: {
        orderBy: { requestedAt: "desc" },
        take: 1,
        select: { vehicleCount: true },
      },
      // As for parks: an approval through revalidation carries the fee and
      // the dates in force, so they win over the company's own fields.
      revalidations: {
        where: { status: "APPROVED" },
        orderBy: { approvedAt: "desc" },
        take: 1,
        select: { monthlyFeeAmount: true, approvedAt: true, validUntil: true },
      },
    },
  });
  const truncated = companies.length > MAX_EXPORT_ROWS;
  const rows = companies.slice(0, MAX_EXPORT_ROWS);
  type Row = (typeof rows)[number];

  const statusLabels = new Map(APPLICATION_STATUS_OPTIONS.map((o) => [o.value, o.label]));
  const reval = (r: Row) => r.revalidations[0];
  const clean = (v: string | null | undefined) => {
    const t = (v ?? "").trim();
    return t.length > 0 ? t : null;
  };
  const distinct = (values: (string | null | undefined)[]) =>
    Array.from(new Set(values.map(clean).filter((v): v is string => v !== null)));

  const columns: ExportColumn<Row>[] = [
    { header: "S/N", width: 6, kind: "number", value: (_r, i) => i + 1 },
    { header: "Company", width: 34, value: (r) => r.companyName },
    { header: "CAC number", width: 16, value: (r) => r.cacNumber },
    { header: "ASIN", width: 18, value: (r) => r.asinNumber },
    { header: "Contact person", width: 26, value: (r) => r.contactPerson },
    { header: "Phone", width: 16, value: (r) => r.contactPhone },
    { header: "Email", width: 28, value: (r) => r.contactEmail },
    { header: "Head office", width: 32, value: (r) => r.address },
    { header: "Terminals", width: 10, kind: "number", value: (r) => r.terminals.length },
    {
      header: "Terminal locations",
      width: 40,
      value: (r) => distinct(r.terminals.map((t) => t.locationAddress)).join("; ") || null,
    },
    {
      header: "LGA",
      width: 18,
      value: (r) => distinct(r.terminals.map((t) => t.motorPark?.lga)).join("; ") || null,
    },
    {
      header: "Vehicles onboarded",
      width: 12,
      kind: "number",
      value: (r) => r._count.vehicles,
    },
    {
      header: "Vehicles declared",
      width: 12,
      kind: "number",
      value: (r) => r.vehicleSubmissionReqs[0]?.vehicleCount ?? r.minFleetSize,
    },
    {
      header: "Status",
      width: 24,
      value: (r) => statusLabels.get(String(r.applicationStatus)) ?? String(r.applicationStatus),
    },
    { header: "Permit status", width: 14, value: (r) => r.permitStatus },
    { header: "Permit number", width: 20, value: (r) => r.permitNumber },
    { header: "Applied on", width: 14, kind: "date", value: (r) => r.appliedAt },
    {
      header: "Approved on",
      width: 14,
      kind: "date",
      value: (r) => reval(r)?.approvedAt ?? r.approvedAt ?? r.permitIssuedAt ?? null,
    },
    {
      header: "Valid until",
      width: 14,
      kind: "date",
      value: (r) => reval(r)?.validUntil ?? r.permitExpiresAt ?? null,
    },
    {
      header: "Monthly fee",
      width: 16,
      kind: "naira",
      value: (r) => reval(r)?.monthlyFeeAmount ?? r.monthlyLevyAmount ?? null,
    },
    { header: "Assessed registration fee", width: 18, kind: "naira", value: (r) => r.assessedFeeAmount },
  ];

  const statusLabel = statusLabels.get(status as never);
  const terminalLabel = statusLabels.get(terminalStatus as never);
  const subtitle = ["Mass transit companies"]
    .concat(statusLabel && status !== "ALL" ? [`Status: ${statusLabel}`] : [])
    .concat(terminalLabel ? [`Added terminal: ${terminalLabel}`] : [])
    .concat(search ? [`Search: ${search}`] : [])
    .join("  ·  ");

  const file = await buildWorkbook({
    sheetName: "Mass transit",
    title: "Anambra State Ministry of Transport — Mass Transit Companies",
    subtitle,
    columns,
    rows,
    truncatedAt: truncated ? MAX_EXPORT_ROWS : undefined,
  });

  await recordAudit({
    action: "DATA_EXPORTED",
    entityType: "MASS_TRANSIT_COMPANIES",
    entityId: "fleet-operators-list",
    changeDescription: `Downloaded the mass transit list (${rows.length} record${rows.length === 1 ? "" : "s"})${
      status && status !== "ALL" ? ` with status ${status}` : ""
    }${terminalStatus ? ` with an added terminal at ${terminalStatus}` : ""}${search ? ` matching "${search}"` : ""}`,
  });

  return xlsxResponse(file, `mass-transit-${lagosDateStamp()}.xlsx`);
}
