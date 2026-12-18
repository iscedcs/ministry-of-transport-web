import "server-only";

import { db } from "@/lib/db";
import { MAX_EXPORT_ROWS } from "@/lib/query-limits";
import type { Prisma } from "@prisma/client";
import { APPLICATION_STATUS_OPTIONS } from "@/lib/utils/labels";
import type { ExportColumn } from "@/lib/xlsx-export";

/**
 * The register AIRS (the Anambra Internal Revenue Service) works from: every
 * motor park the Ministry has approved, with who runs it, its ASIN, where it
 * is and what it pays.
 *
 * "Approved" means the park holds an approval to operate — a full approval or
 * a temporary one — the same two statuses the rest of the platform treats as
 * approved. A park that was rejected, revoked, is still in the queue, or was
 * deactivated as a mistake is not on it (deactivated records are filtered out
 * by the database client itself, see lib/deactivation-filter.ts).
 *
 * One function feeds both the AIRS page and its Excel file, so what an officer
 * sees on screen and what they download cannot disagree.
 */

export const APPROVED_PARK_STATUSES = ["APPROVED", "TEMPORAL_APPROVAL"] as const;

/** Where a park came from: applied for as a park, or made from a mass transit company's terminal. */
export type ParkType = "Motor park" | "Mass transit terminal";

export interface ApprovedParkRow {
  id: string;
  parkId: string | null;
  name: string;
  type: ParkType;
  facilityType: string | null;
  /** The transport company or union that runs the park, if one is named. */
  operator: string | null;
  /** The person we hold as the park's owner / manager. */
  owner: string;
  phone: string;
  email: string;
  asin: string;
  address: string;
  townCity: string;
  lga: string;
  /** "Approved", "Temporary approval", or the park's status while it is not yet approved. */
  approval: string;
  /** The park's own status, for exports that include parks still in the queue. */
  permitStatus: string | null;
  appliedOn: Date;
  approvedOn: Date | null;
  validUntil: Date | null;
  permitNumber: string | null;
  /** What the park pays each month, in kobo. Null when none has been set. */
  monthlyFeeKobo: number | null;
  /** The one-off fee assessed at registration, in kobo. */
  assessedFeeKobo: number | null;
}

export interface ApprovedParkFilters {
  /** Every word must appear somewhere in the row. */
  q?: string;
  lga?: string;
}

const clean = (v: string | null | undefined) => {
  const t = (v ?? "").trim();
  return t.length > 0 ? t : "";
};

/** What a register row needs from a park. Shared by the AIRS page and the staff export. */
export const PARK_REGISTER_SELECT = {
  id: true,
  parkId: true,
  businessName: true,
  facilityType: true,
  transportCompanyName: true,
  contactPerson: true,
  contactPhone: true,
  contactEmail: true,
  anssidNumber: true,
  streetAddress: true,
  townCity: true,
  lga: true,
  applicationStatus: true,
  permitStatus: true,
  appliedAt: true,
  approvedAt: true,
  permitIssuedAt: true,
  permitExpiresAt: true,
  permitNumber: true,
  monthlyLevyAmount: true,
  assessedFeeAmount: true,
  // A park approved through revalidation is governed by that approval: its
  // certificate carries the fee and the dates in force (see
  // lib/park-approval-origin.ts), so those win over the park's own fields.
  revalidations: {
    where: { status: "APPROVED" },
    orderBy: { approvedAt: "desc" },
    take: 1,
    select: { monthlyFeeAmount: true, approvedAt: true, validUntil: true },
  },
  // A mass transit terminal becomes a park on approval, carrying the company's
  // monthly levy. It is on this register as a park; this marks which ones.
  terminal: { select: { id: true } },
} satisfies Prisma.MotorParkSelect;

type ParkRecord = Prisma.MotorParkGetPayload<{ select: typeof PARK_REGISTER_SELECT }>;

const STATUS_LABELS = new Map(APPLICATION_STATUS_OPTIONS.map((o) => [o.value, o.label]));

export function toRegisterRow(p: ParkRecord): ApprovedParkRow {
  const reval = p.revalidations[0];
  const status = String(p.applicationStatus);
  return {
    id: p.id,
    parkId: p.parkId,
    name: clean(p.businessName),
    type: p.terminal ? "Mass transit terminal" : "Motor park",
    facilityType: clean(p.facilityType) || null,
    operator: clean(p.transportCompanyName) || null,
    owner: clean(p.contactPerson),
    phone: clean(p.contactPhone),
    email: clean(p.contactEmail),
    asin: clean(p.anssidNumber),
    address: clean(p.streetAddress),
    townCity: clean(p.townCity),
    lga: clean(p.lga),
    approval:
      status === "APPROVED"
        ? "Approved"
        : status === "TEMPORAL_APPROVAL"
          ? "Temporary approval"
          : (STATUS_LABELS.get(status) ?? status),
    permitStatus: p.permitStatus ? String(p.permitStatus) : null,
    appliedOn: p.appliedAt,
    approvedOn: reval?.approvedAt ?? p.approvedAt ?? p.permitIssuedAt ?? null,
    validUntil: reval?.validUntil ?? p.permitExpiresAt ?? null,
    permitNumber: p.permitNumber,
    monthlyFeeKobo: reval?.monthlyFeeAmount ?? p.monthlyLevyAmount ?? null,
    assessedFeeKobo: p.assessedFeeAmount ?? null,
  };
}

/**
 * Every approved park, unfiltered. Small enough to hold in memory (hundreds of
 * rows), which is what lets the page's numbers and the file's rows come from
 * the same list.
 */
async function loadApprovedParks(): Promise<{ rows: ApprovedParkRow[]; truncated: boolean }> {
  const parks = await db.motorPark.findMany({
    where: { applicationStatus: { in: [...APPROVED_PARK_STATUSES] } },
    orderBy: [{ lga: "asc" }, { businessName: "asc" }],
    take: MAX_EXPORT_ROWS + 1,
    select: PARK_REGISTER_SELECT,
  });

  return {
    rows: parks.slice(0, MAX_EXPORT_ROWS).map(toRegisterRow),
    truncated: parks.length > MAX_EXPORT_ROWS,
  };
}

const haystack = (r: ApprovedParkRow) =>
  [r.name, r.type, r.operator, r.owner, r.phone, r.asin, r.parkId, r.address, r.townCity, r.lga, r.permitNumber]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

export interface ApprovedParkRegister {
  /** The rows matching the filters. */
  rows: ApprovedParkRow[];
  /** All approved parks, ignoring the filters — for the totals and LGA list. */
  all: ApprovedParkRow[];
  lgas: string[];
  truncated: boolean;
}

export async function getApprovedParkRegister(
  filters: ApprovedParkFilters = {},
): Promise<ApprovedParkRegister> {
  const { rows: all, truncated } = await loadApprovedParks();

  const words = (filters.q ?? "")
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2)
    .slice(0, 6);
  const lga = clean(filters.lga).toLowerCase();

  const rows = all.filter((r) => {
    if (lga && r.lga.toLowerCase() !== lga) return false;
    if (words.length === 0) return true;
    const text = haystack(r);
    return words.every((w) => text.includes(w));
  });

  const lgas = Array.from(new Set(all.map((r) => r.lga).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b),
  );

  return { rows, all, lgas, truncated };
}

/** The column set for the AIRS Excel file. */
export const APPROVED_PARK_COLUMNS: ExportColumn<ApprovedParkRow>[] = [
  { header: "S/N", width: 6, kind: "number", value: (_r, i) => i + 1 },
  { header: "Park name", width: 34, value: (r) => r.name },
  { header: "Type", width: 20, value: (r) => r.type },
  { header: "Park ID", width: 18, value: (r) => r.parkId },
  { header: "ASIN", width: 18, value: (r) => r.asin },
  { header: "Owner / manager", width: 26, value: (r) => r.owner },
  { header: "Phone", width: 16, value: (r) => r.phone },
  { header: "Email", width: 28, value: (r) => r.email },
  { header: "Operator / company", width: 28, value: (r) => r.operator },
  { header: "Facility type", width: 14, value: (r) => r.facilityType },
  { header: "Address", width: 30, value: (r) => r.address },
  { header: "Town / city", width: 16, value: (r) => r.townCity },
  { header: "LGA", width: 16, value: (r) => r.lga },
  { header: "Approval", width: 18, value: (r) => r.approval },
  { header: "Approved on", width: 14, kind: "date", value: (r) => r.approvedOn },
  { header: "Valid until", width: 14, kind: "date", value: (r) => r.validUntil },
  { header: "Monthly fee", width: 16, kind: "naira", value: (r) => r.monthlyFeeKobo },
  { header: "Assessed registration fee", width: 18, kind: "naira", value: (r) => r.assessedFeeKobo },
];

export interface AirsSummary {
  approvedParks: number;
  temporaryParks: number;
  /** Sum of the monthly fees that are set, in kobo. */
  monthlyFeesKobo: number;
  parksWithoutFee: number;
  lgaCount: number;
  /** Vehicles onboarded, per register. Counts only. */
  vehicles: { label: string; count: number }[];
  vehicleTotal: number;
}

export function summarise(all: ApprovedParkRow[]): Omit<AirsSummary, "vehicles" | "vehicleTotal"> {
  return {
    approvedParks: all.length,
    temporaryParks: all.filter((r) => r.approval !== "Approved").length,
    monthlyFeesKobo: all.reduce((n, r) => n + (r.monthlyFeeKobo ?? 0), 0),
    parksWithoutFee: all.filter((r) => r.monthlyFeeKobo === null).length,
    lgaCount: new Set(all.map((r) => r.lga).filter(Boolean)).size,
  };
}

/**
 * How many vehicles are on each register. Numbers only — no plate, owner or
 * driver ever reaches AIRS. A vehicle on two registers is counted under each.
 */
export async function getVehicleCounts(): Promise<{ label: string; count: number }[]> {
  const [tracas, massTransit, cvr, rtean, towing, logistics] = await Promise.all([
    db.tracasVehicle.count(),
    db.vehicle.count({ where: { removedAt: null } }),
    db.cvrVehicle.count(),
    db.rteanVehicle.count(),
    db.towingVan.count(),
    db.logisticsVehicle.count(),
  ]);
  return [
    { label: "TRACAS", count: tracas },
    { label: "Mass transit", count: massTransit },
    { label: "Commercial vehicles", count: cvr },
    { label: "RTEAN", count: rtean },
    { label: "Towing vans", count: towing },
    { label: "Logistics", count: logistics },
  ];
}

// ── Other approved items that carry a fee ──────────────────────────────────
// A mass transit company's terminals are already on the parks register above,
// each carrying the company's monthly levy. This register is the same money
// seen by PAYER: one row per approved company, with how many terminals it has.
// Its fee must never be added to the parks total, or the same levy counts twice.
// Logistics has no parks behind it, so its rows stand alone.

export type PayerKind = "mass-transit" | "logistics";

export interface PayerRow {
  id: string;
  name: string;
  /** "Mass transit company", "Logistics company" or "Logistics (individual)". */
  type: string;
  contact: string;
  phone: string;
  email: string;
  asin: string;
  cac: string;
  address: string;
  /** Approved terminals (mass transit) or declared vehicles (logistics). */
  units: number;
  approval: string;
  approvedOn: Date | null;
  validUntil: Date | null;
  permitNumber: string | null;
  monthlyFeeKobo: number | null;
  assessedFeeKobo: number | null;
}

export interface PayerRegister {
  rows: PayerRow[];
  all: PayerRow[];
  truncated: boolean;
}

const approvalLabel = (status: string) =>
  status === "APPROVED" ? "Approved" : status === "TEMPORAL_APPROVAL" ? "Temporary approval" : status;

async function loadMassTransit(): Promise<{ rows: PayerRow[]; truncated: boolean }> {
  const companies = await db.massTransitCompany.findMany({
    where: { applicationStatus: { in: [...APPROVED_PARK_STATUSES] } },
    orderBy: { companyName: "asc" },
    take: MAX_EXPORT_ROWS + 1,
    select: {
      id: true,
      companyName: true,
      contactPerson: true,
      contactPhone: true,
      contactEmail: true,
      asinNumber: true,
      cacNumber: true,
      address: true,
      applicationStatus: true,
      approvedAt: true,
      permitIssuedAt: true,
      permitExpiresAt: true,
      permitNumber: true,
      monthlyLevyAmount: true,
      assessedFeeAmount: true,
      _count: {
        select: { terminals: { where: { applicationStatus: { in: [...APPROVED_PARK_STATUSES] } } } },
      },
      // As for parks: an approval through revalidation carries the fee and the
      // dates in force, so they win over the company's own fields.
      revalidations: {
        where: { status: "APPROVED" },
        orderBy: { approvedAt: "desc" },
        take: 1,
        select: { monthlyFeeAmount: true, approvedAt: true, validUntil: true },
      },
    },
  });
  return {
    truncated: companies.length > MAX_EXPORT_ROWS,
    rows: companies.slice(0, MAX_EXPORT_ROWS).map((c) => {
      const reval = c.revalidations[0];
      return {
        id: c.id,
        name: clean(c.companyName),
        type: "Mass transit company",
        contact: clean(c.contactPerson),
        phone: clean(c.contactPhone),
        email: clean(c.contactEmail),
        asin: clean(c.asinNumber),
        cac: clean(c.cacNumber),
        address: clean(c.address),
        units: c._count.terminals,
        approval: approvalLabel(String(c.applicationStatus)),
        approvedOn: reval?.approvedAt ?? c.approvedAt ?? c.permitIssuedAt ?? null,
        validUntil: reval?.validUntil ?? c.permitExpiresAt ?? null,
        permitNumber: c.permitNumber,
        monthlyFeeKobo: reval?.monthlyFeeAmount ?? c.monthlyLevyAmount ?? null,
        assessedFeeKobo: c.assessedFeeAmount ?? null,
      };
    }),
  };
}

async function loadLogistics(): Promise<{ rows: PayerRow[]; truncated: boolean }> {
  const applicants = await db.logisticsApplicant.findMany({
    where: { applicationStatus: { in: [...APPROVED_PARK_STATUSES] } },
    orderBy: [{ companyName: "asc" }, { contactPerson: "asc" }],
    take: MAX_EXPORT_ROWS + 1,
    select: {
      id: true,
      applicantType: true,
      companyName: true,
      contactPerson: true,
      contactPhone: true,
      contactEmail: true,
      asinNumber: true,
      cacNumber: true,
      address: true,
      applicationStatus: true,
      commissionerApprovedAt: true,
      permitIssuedAt: true,
      permitNumber: true,
      monthlyFeeAmount: true,
      _count: { select: { vehicles: true } },
    },
  });
  return {
    truncated: applicants.length > MAX_EXPORT_ROWS,
    rows: applicants.slice(0, MAX_EXPORT_ROWS).map((a) => ({
      id: a.id,
      name: clean(a.companyName) || clean(a.contactPerson),
      type: a.applicantType === "COMPANY" ? "Logistics company" : "Logistics (individual)",
      contact: clean(a.contactPerson),
      phone: clean(a.contactPhone),
      email: clean(a.contactEmail),
      asin: clean(a.asinNumber),
      cac: clean(a.cacNumber),
      address: clean(a.address),
      units: a._count.vehicles,
      approval: approvalLabel(String(a.applicationStatus)),
      approvedOn: a.commissionerApprovedAt ?? a.permitIssuedAt ?? null,
      // A logistics approval has no expiry date of its own.
      validUntil: null,
      permitNumber: a.permitNumber,
      monthlyFeeKobo: a.monthlyFeeAmount ?? null,
      assessedFeeKobo: null,
    })),
  };
}

const payerText = (r: PayerRow) =>
  [r.name, r.type, r.contact, r.phone, r.asin, r.cac, r.address, r.permitNumber]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

export async function getPayerRegister(
  kind: PayerKind,
  filters: { q?: string } = {},
): Promise<PayerRegister> {
  const { rows: all, truncated } = kind === "mass-transit" ? await loadMassTransit() : await loadLogistics();
  const words = (filters.q ?? "")
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2)
    .slice(0, 6);
  const rows = words.length === 0 ? all : all.filter((r) => words.every((w) => payerText(r).includes(w)));
  return { rows, all, truncated };
}

/** Excel columns for a payer register. `unitHeader` names what is counted. */
export function payerColumns(unitHeader: string, isMassTransit: boolean): ExportColumn<PayerRow>[] {
  return [
    { header: "S/N", width: 6, kind: "number", value: (_r, i) => i + 1 },
    { header: isMassTransit ? "Company" : "Company / operator", width: 34, value: (r) => r.name },
    { header: "Type", width: 22, value: (r) => r.type },
    { header: "CAC number", width: 16, value: (r) => r.cac },
    { header: "ASIN", width: 18, value: (r) => r.asin },
    { header: "Contact person", width: 26, value: (r) => r.contact },
    { header: "Phone", width: 16, value: (r) => r.phone },
    { header: "Email", width: 28, value: (r) => r.email },
    { header: "Address", width: 32, value: (r) => r.address },
    { header: unitHeader, width: 12, kind: "number", value: (r) => r.units },
    { header: "Approval", width: 18, value: (r) => r.approval },
    { header: "Approved on", width: 14, kind: "date", value: (r) => r.approvedOn },
    { header: "Valid until", width: 14, kind: "date", value: (r) => r.validUntil },
    { header: "Permit number", width: 20, value: (r) => r.permitNumber },
    { header: "Monthly fee", width: 16, kind: "naira", value: (r) => r.monthlyFeeKobo },
    ...(isMassTransit
      ? [{ header: "Assessed registration fee", width: 18, kind: "naira" as const, value: (r: PayerRow) => r.assessedFeeKobo }]
      : []),
  ];
}
