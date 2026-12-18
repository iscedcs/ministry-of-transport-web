/**
 * Staff search across every register.
 *
 * Unlike the public search (app/actions/public-search.ts), this matches parts
 * of names, plates, phone numbers and reference numbers, so it is for signed-in
 * staff only.
 *
 * Each section below lists the roles that may already open its pages. Search
 * must never show someone a record they could not otherwise get to, so a new
 * section needs the same roles as the page it links to.
 *
 * The one exception is PLATE_CHECK_ROLES: vehicle inspection can look up any
 * plate, but gets only the result line, not a way into the record.
 */
import "server-only";

import type { Prisma, UserRole } from "@prisma/client";
import { db } from "@/lib/db";
import { getCvrViewRoles } from "@/lib/cvr-roles";
import { ENFORCEMENT_VIEWER_ROLES } from "@/lib/enforcement-roles";
import { FLEET_VIEW_ROLES } from "@/lib/fleet-roles";
import { LOGISTICS_BASE_VIEW_ROLES } from "@/lib/logistics-roles";
import { getPlateSearchVariants } from "@/lib/plate-validation";
import { SEARCH_ROLES } from "@/lib/search-roles";
import { TOWING_BASE_VIEW_ROLES } from "@/lib/towing-roles";
import { ROLE_LABELS } from "@/lib/utils/labels";

export const SEARCH_MIN_LENGTH = 3;
const PER_SECTION = 8;

export interface SearchHit {
  id: string;
  title: string;
  detail: string;
  status?: string;
  /** Missing when the searcher may see the result but not open the record. */
  href?: string;
}

/** A hit as a section finds it, before the searcher's access is applied. */
interface Found extends SearchHit {
  /** The public verification page, offered to those who cannot open `href`. */
  publicHref?: string;
}

export interface SearchSection {
  label: string;
  hits: SearchHit[];
  /** There are more matches than are shown. */
  more: boolean;
}

// ── Matching ────────────────────────────────────────────────────────────────

interface Query {
  words: string[];
  /** The ways the whole query could have been written as a plate number. */
  plates: string[];
  /** Match nothing but plate numbers. */
  plateOnly: boolean;
}

type Like = { contains: string; mode: "insensitive" };
type Clause<W> = (value: Like) => W;

const like = (value: string): Like => ({ contains: value, mode: "insensitive" });

function parse(text: string): Query {
  return {
    plateOnly: false,
    words: text.split(/\s+/).filter(Boolean).slice(0, 6),
    // Short variants would match nearly everything.
    plates: getPlateSearchVariants(text).filter((v) => v.length >= SEARCH_MIN_LENGTH),
  };
}

/**
 * Matches when every word is found in one of `fields` (so "Okeke John" finds
 * John Okeke), or the whole query is found in one of `plateFields` however the
 * plate was spaced or dashed.
 */
function match<W>(q: Query, fields: Clause<W>[], plateFields: Clause<W>[] = []): W {
  const byPlate = plateFields.flatMap((field) => q.plates.map((plate) => field(like(plate))));
  if (q.plateOnly) return { OR: byPlate } as W;
  return {
    OR: [
      { AND: q.words.map((word) => ({ OR: fields.map((field) => field(like(word))) })) },
      ...byPlate,
    ],
  } as W;
}

// ── Display ─────────────────────────────────────────────────────────────────

const join = (...parts: (string | null | undefined | false)[]) =>
  parts.filter(Boolean).join(" · ");

/** "PENDING_PS_APPROVAL" -> "Pending ps approval" */
const readable = (status: string | null | undefined) =>
  status ? status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, " ") : undefined;

// ── Sections ────────────────────────────────────────────────────────────────

interface Section {
  label: string;
  roles: readonly UserRole[];
  /** A vehicle register, so PLATE_CHECK_ROLES may search its plates. */
  vehicles?: boolean;
  find: (q: Query, role: UserRole, take: number) => Promise<Found[]>;
}

const PLATE_CHECK_ROLES: UserRole[] = ["VEHICLE_INSPECTION_OFFICER", "HOD_VIS"];

/** The motor park and mass transit registers are open to all but TRACAS ICT. */
const REGISTER_ROLES = SEARCH_ROLES.filter((r) => r !== "ICT_OFFICER_TRACAS");

const BOAT_ROLES: UserRole[] = [
  "COMMISSIONER",
  "PERMANENT_SECRETARY",
  "HOD_TRANSPORT_OPS",
  "HOD_PARKS",
  "FIELD_INSPECTOR",
  "SYSTEM_ADMIN",
  "ADMIN",
  "ENUMERATOR",
];

const REVALIDATION_ROLES: UserRole[] = [
  "HOD_PARKS_REVALIDATION",
  "HOD_TRANSPORT_OPS",
  "HOD_VIS",
  "COMMISSIONER",
  "PERMANENT_SECRETARY",
  "SYSTEM_ADMIN",
  "ADMIN",
  "FIELD_INSPECTOR",
  "VEHICLE_INSPECTION_OFFICER",
  "ENUMERATOR",
];

const USER_ROLES: UserRole[] = ["PERMANENT_SECRETARY", "SYSTEM_ADMIN", "ADMIN"];

const PAYMENT_ROLES: UserRole[] = [
  "COMMISSIONER",
  "PERMANENT_SECRETARY",
  "FINANCE_OFFICER",
  "SYSTEM_ADMIN",
  "ADMIN",
];

function sections(cvrRoles: UserRole[]): Section[] {
  return [
    {
      label: "Motor parks",
      roles: REGISTER_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.motorPark.findMany({
          where: match<Prisma.MotorParkWhereInput>(q, [
            (v) => ({ businessName: v }),
            (v) => ({ transportCompanyName: v }),
            (v) => ({ anssidNumber: v }),
            (v) => ({ parkId: v }),
            (v) => ({ permitNumber: v }),
            (v) => ({ cacRegistrationNumber: v }),
            (v) => ({ contactPerson: v }),
            (v) => ({ contactPhone: v }),
            (v) => ({ contactEmail: v }),
            (v) => ({ townCity: v }),
            (v) => ({ lga: v }),
          ]),
          select: {
            id: true,
            businessName: true,
            anssidNumber: true,
            parkId: true,
            townCity: true,
            lga: true,
            contactPerson: true,
            applicationStatus: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((p) => ({
          id: p.id,
          title: p.businessName,
          detail: join(
            p.parkId,
            `ASIN ${p.anssidNumber}`,
            join(p.townCity, p.lga),
            p.contactPerson,
          ),
          status: readable(p.applicationStatus),
          href: `/motor-parks/${p.id}`,
        }));
      },
    },
    {
      label: "Mass transit companies",
      roles: REGISTER_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.massTransitCompany.findMany({
          where: match<Prisma.MassTransitCompanyWhereInput>(q, [
            (v) => ({ companyName: v }),
            (v) => ({ asinNumber: v }),
            (v) => ({ cacNumber: v }),
            (v) => ({ permitNumber: v }),
            (v) => ({ contactPerson: v }),
            (v) => ({ contactPhone: v }),
            (v) => ({ contactEmail: v }),
          ]),
          select: {
            id: true,
            companyName: true,
            asinNumber: true,
            cacNumber: true,
            contactPerson: true,
            applicationStatus: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((c) => ({
          id: c.id,
          title: c.companyName,
          detail: join(
            c.asinNumber && `ASIN ${c.asinNumber}`,
            c.cacNumber && `CAC ${c.cacNumber}`,
            c.contactPerson,
          ),
          status: readable(c.applicationStatus),
          href: `/fleet-operators/${c.id}`,
        }));
      },
    },
    {
      label: "Mass transit vehicles",
      roles: REGISTER_ROLES,
      vehicles: true,
      find: async (q, _role, take) => {
        const rows = await db.vehicle.findMany({
          where: match<Prisma.VehicleWhereInput>(
            q,
            [
              (v) => ({ registrationNumber: v }),
              (v) => ({ engineNumber: v }),
              (v) => ({ chassisNumber: v }),
              (v) => ({ stickerNumber: v }),
            ],
            [(v) => ({ registrationNumber: v })],
          ),
          select: {
            id: true,
            registrationNumber: true,
            make: true,
            model: true,
            status: true,
            companyId: true,
            company: { select: { companyName: true } },
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((v) => ({
          id: v.id,
          title: v.registrationNumber,
          detail: join(`${v.make} ${v.model}`.trim(), v.company.companyName),
          status: readable(v.status),
          href: `/fleet-operators/${v.companyId}`,
        }));
      },
    },
    {
      label: "Mass transit drivers",
      roles: REGISTER_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.driver.findMany({
          where: {
            AND: [
              match<Prisma.DriverWhereInput>(q, [
                (v) => ({ fullName: v }),
                (v) => ({ phoneNumber: v }),
                (v) => ({ licenseNumber: v }),
                (v) => ({ ngnDrivingLicenseNumber: v }),
              ]),
              { company: { deactivatedAt: null } },
            ],
          },
          select: {
            id: true,
            fullName: true,
            phoneNumber: true,
            licenseNumber: true,
            status: true,
            companyId: true,
            company: { select: { companyName: true } },
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((d) => ({
          id: d.id,
          title: d.fullName,
          detail: join(d.phoneNumber, `Licence ${d.licenseNumber}`, d.company.companyName),
          status: readable(d.status),
          href: `/fleet-operators/${d.companyId}`,
        }));
      },
    },
    {
      label: "Park staff",
      roles: REGISTER_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.parkStaff.findMany({
          where: {
            AND: [
              match<Prisma.ParkStaffWhereInput>(q, [
                (v) => ({ name: v }),
                (v) => ({ securityCode: v }),
              ]),
              { motorPark: { deactivatedAt: null } },
            ],
          },
          select: {
            id: true,
            name: true,
            role: true,
            securityCode: true,
            status: true,
            motorParkId: true,
            motorPark: { select: { businessName: true } },
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((s) => ({
          id: s.id,
          title: s.name,
          detail: join(s.role, s.securityCode, s.motorPark.businessName),
          status: readable(s.status),
          href: `/motor-parks/${s.motorParkId}/staff`,
        }));
      },
    },
    {
      label: "TRACAS vehicles",
      roles: FLEET_VIEW_ROLES,
      vehicles: true,
      find: async (q, _role, take) => {
        const rows = await db.tracasVehicle.findMany({
          where: match<Prisma.TracasVehicleWhereInput>(
            q,
            [
              (v) => ({ registrationNumber: v }),
              (v) => ({ fleetNumber: v }),
              (v) => ({ authorityRef: v }),
              (v) => ({ engineNumber: v }),
              (v) => ({ chassisNumber: v }),
              (v) => ({ ownerName: v }),
              (v) => ({ ownerPhone: v }),
              (v) => ({ ownerNIN: v }),
              (v) => ({ sticker: { stickerCode: v } }),
            ],
            [(v) => ({ registrationNumber: v })],
          ),
          select: {
            id: true,
            registrationNumber: true,
            fleetNumber: true,
            category: true,
            ownerName: true,
            status: true,
            authorityRef: true,
            assignedDriver: { select: { fullName: true } },
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((v) => ({
          id: v.id,
          title: v.registrationNumber,
          detail: join(
            `Fleet ${v.fleetNumber}`,
            v.category,
            v.ownerName && `Owner ${v.ownerName}`,
            v.assignedDriver && `Driver ${v.assignedDriver.fullName}`,
          ),
          status: readable(v.status),
          href: `/tracas/${v.id}`,
          publicHref: `/verify/tracas/${encodeURIComponent(v.authorityRef)}`,
        }));
      },
    },
    {
      label: "TRACAS drivers",
      roles: FLEET_VIEW_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.tracasDriver.findMany({
          where: match<Prisma.TracasDriverWhereInput>(q, [
            (v) => ({ fullName: v }),
            (v) => ({ phoneNumber: v }),
            (v) => ({ licenseNumber: v }),
            (v) => ({ asinNumber: v }),
            (v) => ({ nin: v }),
            (v) => ({ securityCode: v }),
          ]),
          select: {
            id: true,
            fullName: true,
            phoneNumber: true,
            asinNumber: true,
            status: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((d) => ({
          id: d.id,
          title: d.fullName,
          detail: join(d.phoneNumber, d.asinNumber && `ASIN ${d.asinNumber}`),
          status: readable(d.status),
          href: `/tracas/driver/${d.id}`,
        }));
      },
    },
    {
      label: "Commercial vehicles",
      roles: cvrRoles,
      vehicles: true,
      find: async (q, _role, take) => {
        const rows = await db.cvrVehicle.findMany({
          where: match<Prisma.CvrVehicleWhereInput>(
            q,
            [
              (v) => ({ plateNumber: v }),
              (v) => ({ chassisNumber: v }),
              (v) => ({ vin: v }),
              (v) => ({ asinNumber: v }),
              (v) => ({ tCode: v }),
              (v) => ({ stickerNumber: v }),
              (v) => ({ ownerName: v }),
              (v) => ({ ownerPhone: v }),
            ],
            [(v) => ({ plateNumber: v })],
          ),
          select: {
            id: true,
            plateNumber: true,
            make: true,
            model: true,
            ownerName: true,
            asinNumber: true,
            status: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((v) => ({
          id: v.id,
          title: v.plateNumber,
          detail: join(
            [v.make, v.model].filter(Boolean).join(" "),
            v.ownerName && `Owner ${v.ownerName}`,
            v.asinNumber && `ASIN ${v.asinNumber}`,
          ),
          status: readable(v.status),
          href: `/commercial-vehicles/${v.id}`,
        }));
      },
    },
    {
      label: "Commercial vehicle drivers",
      roles: cvrRoles,
      find: async (q, _role, take) => {
        const rows = await db.cvrDriver.findMany({
          where: match<Prisma.CvrDriverWhereInput>(q, [
            (v) => ({ fullName: v }),
            (v) => ({ phoneNumber: v }),
          ]),
          select: {
            id: true,
            fullName: true,
            phoneNumber: true,
            vehicles: { select: { id: true, plateNumber: true }, take: 1 },
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((d) => ({
          id: d.id,
          title: d.fullName,
          detail: join(d.phoneNumber, d.vehicles[0] && `Drives ${d.vehicles[0].plateNumber}`),
          href: d.vehicles[0]
            ? `/commercial-vehicles/${d.vehicles[0].id}`
            : "/commercial-vehicles",
        }));
      },
    },
    {
      label: "RTEAN vehicles",
      roles: cvrRoles,
      vehicles: true,
      find: async (q, _role, take) => {
        const rows = await db.rteanVehicle.findMany({
          where: match<Prisma.RteanVehicleWhereInput>(
            q,
            [
              (v) => ({ plateNumber: v }),
              (v) => ({ chassisNumber: v }),
              (v) => ({ vin: v }),
              (v) => ({ asinNumber: v }),
              (v) => ({ tCode: v }),
              (v) => ({ stickerNumber: v }),
              (v) => ({ membershipNumber: v }),
              (v) => ({ ownerName: v }),
              (v) => ({ ownerPhone: v }),
            ],
            [(v) => ({ plateNumber: v })],
          ),
          select: {
            id: true,
            plateNumber: true,
            make: true,
            model: true,
            ownerName: true,
            membershipNumber: true,
            status: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((v) => ({
          id: v.id,
          title: v.plateNumber,
          detail: join(
            [v.make, v.model].filter(Boolean).join(" "),
            v.ownerName && `Owner ${v.ownerName}`,
            v.membershipNumber && `Member ${v.membershipNumber}`,
          ),
          status: readable(v.status),
          href: `/rtean/${v.id}`,
        }));
      },
    },
    {
      label: "RTEAN drivers",
      roles: cvrRoles,
      find: async (q, _role, take) => {
        const rows = await db.rteanDriver.findMany({
          where: match<Prisma.RteanDriverWhereInput>(q, [
            (v) => ({ fullName: v }),
            (v) => ({ phoneNumber: v }),
          ]),
          select: {
            id: true,
            fullName: true,
            phoneNumber: true,
            vehicles: { select: { id: true, plateNumber: true }, take: 1 },
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((d) => ({
          id: d.id,
          title: d.fullName,
          detail: join(d.phoneNumber, d.vehicles[0] && `Drives ${d.vehicles[0].plateNumber}`),
          href: d.vehicles[0] ? `/rtean/${d.vehicles[0].id}` : "/rtean",
        }));
      },
    },
    {
      label: "Boats",
      roles: BOAT_ROLES,
      find: async (q, _role, take) => {
        // Boat stickers point at their boat by id, with no relation to filter on.
        const stickers = await db.boatSticker.findMany({
          where: {
            AND: [
              match<Prisma.BoatStickerWhereInput>(q, [(v) => ({ stickerCode: v })]),
              { assignedBoatId: { not: null } },
            ],
          },
          select: { assignedBoatId: true },
          take,
        });
        const rows = await db.boat.findMany({
          where: {
            OR: [
              match<Prisma.BoatWhereInput>(
                q,
                [
                  (v) => ({ name: v }),
                  (v) => ({ registrationNumber: v }),
                  (v) => ({ securityCode: v }),
                  (v) => ({ engineNumber: v }),
                  (v) => ({ chassisNumber: v }),
                ],
                [(v) => ({ registrationNumber: v })],
              ),
              { id: { in: stickers.map((s) => s.assignedBoatId!) } },
            ],
          },
          select: {
            id: true,
            name: true,
            registrationNumber: true,
            boatType: true,
            status: true,
            assignedRider: { select: { fullName: true } },
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((b) => ({
          id: b.id,
          title: b.registrationNumber,
          detail: join(b.name, b.boatType, b.assignedRider && `Rider ${b.assignedRider.fullName}`),
          status: readable(b.status),
          href: `/verify/boat/${b.id}`,
        }));
      },
    },
    {
      label: "Boat riders",
      roles: BOAT_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.boatRider.findMany({
          where: match<Prisma.BoatRiderWhereInput>(q, [
            (v) => ({ fullName: v }),
            (v) => ({ phoneNumber: v }),
            (v) => ({ licenseNumber: v }),
          ]),
          select: { id: true, fullName: true, phoneNumber: true, status: true },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((r) => ({
          id: r.id,
          title: r.fullName,
          detail: r.phoneNumber,
          status: readable(r.status),
          href: "/boats",
        }));
      },
    },
    {
      label: "Towing vans",
      roles: TOWING_BASE_VIEW_ROLES,
      vehicles: true,
      find: async (q, _role, take) => {
        const rows = await db.towingVan.findMany({
          where: match<Prisma.TowingVanWhereInput>(
            q,
            [
              (v) => ({ plateNumber: v }),
              (v) => ({ chassisNumber: v }),
              (v) => ({ stickerNumber: v }),
              (v) => ({ permitNumber: v }),
              (v) => ({ operatorName: v }),
              (v) => ({ operatorPhone: v }),
              (v) => ({ associationName: v }),
            ],
            [(v) => ({ plateNumber: v })],
          ),
          select: {
            id: true,
            plateNumber: true,
            operatorName: true,
            vehicleType: true,
            status: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((t) => ({
          id: t.id,
          title: t.plateNumber,
          detail: join(t.vehicleType, `Operator ${t.operatorName}`),
          status: readable(t.status),
          href: `/towing-vans/${t.id}`,
        }));
      },
    },
    {
      label: "Logistics companies",
      roles: LOGISTICS_BASE_VIEW_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.logisticsApplicant.findMany({
          where: match<Prisma.LogisticsApplicantWhereInput>(q, [
            (v) => ({ companyName: v }),
            (v) => ({ contactPerson: v }),
            (v) => ({ contactPhone: v }),
            (v) => ({ contactEmail: v }),
            (v) => ({ cacNumber: v }),
            (v) => ({ asinNumber: v }),
            (v) => ({ permitNumber: v }),
          ]),
          select: {
            id: true,
            companyName: true,
            contactPerson: true,
            asinNumber: true,
            applicationStatus: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((a) => ({
          id: a.id,
          title: a.companyName || a.contactPerson,
          detail: join(a.asinNumber && `ASIN ${a.asinNumber}`, a.companyName && a.contactPerson),
          status: readable(a.applicationStatus),
          href: `/logistics/${a.id}`,
        }));
      },
    },
    {
      label: "Logistics vehicles",
      roles: LOGISTICS_BASE_VIEW_ROLES,
      vehicles: true,
      find: async (q, _role, take) => {
        const rows = await db.logisticsVehicle.findMany({
          where: match<Prisma.LogisticsVehicleWhereInput>(
            q,
            [
              (v) => ({ plateNumber: v }),
              (v) => ({ chassisNumber: v }),
              (v) => ({ stickerNumber: v }),
            ],
            [(v) => ({ plateNumber: v })],
          ),
          select: {
            id: true,
            plateNumber: true,
            vehicleType: true,
            applicantId: true,
            applicant: { select: { companyName: true, contactPerson: true } },
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((v) => ({
          id: v.id,
          title: v.plateNumber,
          detail: join(v.vehicleType, v.applicant.companyName || v.applicant.contactPerson),
          href: `/logistics/${v.applicantId}`,
        }));
      },
    },
    {
      label: "Revalidation applications",
      roles: REVALIDATION_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.revalidationApplication.findMany({
          where: match<Prisma.RevalidationApplicationWhereInput>(q, [
            (v) => ({ parkName: v }),
            (v) => ({ ownerName: v }),
            (v) => ({ representativeName: v }),
            (v) => ({ asinNumber: v }),
            (v) => ({ phoneNumber: v }),
            (v) => ({ cacRegistrationNumber: v }),
            (v) => ({ revalidationNumber: v }),
            (v) => ({ existingApprovalNum: v }),
          ]),
          select: {
            id: true,
            parkName: true,
            ownerName: true,
            asinNumber: true,
            revalidationNumber: true,
            status: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((r) => ({
          id: r.id,
          title: r.parkName,
          detail: join(
            r.revalidationNumber,
            r.asinNumber && `ASIN ${r.asinNumber}`,
            r.ownerName,
          ),
          status: readable(r.status),
          href: `/admin/revalidation-queue/${r.id}`,
        }));
      },
    },
    {
      label: "Special Enforcement Unit",
      roles: ENFORCEMENT_VIEWER_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.parkMonitorApplication.findMany({
          where: match<Prisma.ParkMonitorApplicationWhereInput>(q, [
            (v) => ({ surname: v }),
            (v) => ({ firstName: v }),
            (v) => ({ otherNames: v }),
            (v) => ({ phoneNumber: v }),
            (v) => ({ nin: v }),
            (v) => ({ idCode: v }),
          ]),
          select: {
            id: true,
            surname: true,
            firstName: true,
            otherNames: true,
            phoneNumber: true,
            idCode: true,
            status: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((m) => ({
          id: m.id,
          title: [m.firstName, m.otherNames, m.surname].filter(Boolean).join(" "),
          detail: join(m.idCode, m.phoneNumber),
          status: readable(m.status),
          href: `/admin/park-monitors/${m.id}`,
        }));
      },
    },
    {
      label: "User accounts",
      roles: USER_ROLES,
      find: async (q, role, take) => {
        const rows = await db.user.findMany({
          where: match<Prisma.UserWhereInput>(q, [
            (v) => ({ firstName: v }),
            (v) => ({ lastName: v }),
            (v) => ({ email: v }),
            (v) => ({ phone: v }),
            (v) => ({ asinNumber: v }),
          ]),
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            asinNumber: true,
            role: true,
            isActive: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((u) => ({
          id: u.id,
          title: `${u.firstName} ${u.lastName}`,
          detail: join(
            ROLE_LABELS[u.role],
            u.email,
            u.phone,
            u.asinNumber && `ASIN ${u.asinNumber}`,
          ),
          status: u.isActive ? "Active" : "Disabled",
          // Admins can list accounts but not open one.
          href: role === "ADMIN" ? "/admin/users" : `/admin/users/${u.id}`,
        }));
      },
    },
    {
      label: "Payments",
      roles: PAYMENT_ROLES,
      find: async (q, _role, take) => {
        const rows = await db.payment.findMany({
          where: match<Prisma.PaymentWhereInput>(q, [
            (v) => ({ payerAsinNumber: v }),
            (v) => ({ payerEmail: v }),
            (v) => ({ payerPhone: v }),
            (v) => ({ paystackTransactionId: v }),
          ]),
          select: {
            id: true,
            amount: true,
            paymentType: true,
            payerEmail: true,
            payerAsinNumber: true,
            status: true,
          },
          orderBy: { createdAt: "desc" },
          take,
        });
        return rows.map((p) => ({
          id: p.id,
          title: `₦${(p.amount / 100).toLocaleString("en-NG")} · ${readable(p.paymentType)}`,
          detail: join(p.payerEmail, p.payerAsinNumber && `ASIN ${p.payerAsinNumber}`),
          status: readable(p.status),
          href: "/payments",
        }));
      },
    },
  ];
}

/**
 * Search everything `role` is allowed to see.
 *
 * The caller must have taken `role` from the signed-in session.
 */
export async function globalSearch(
  text: string,
  role: UserRole,
  options: {
    /**
     * Treat `text` as a plate number: search only the vehicle registers, and
     * only their plates. For showing "what the Ministry holds on this plate"
     * beside another check. Each role still sees only what it may already see.
     */
    plateOnly?: boolean;
  } = {},
): Promise<{ searched: string[]; results: SearchSection[] }> {
  if (!SEARCH_ROLES.includes(role)) return { searched: [], results: [] };

  const allowed = sections(await getCvrViewRoles()).flatMap((s) => {
    // `limited`: this role may check a plate here but not open the record.
    if (options.plateOnly && !s.vehicles) return [];
    if (s.roles.includes(role)) return [{ ...s, plateOnly: Boolean(options.plateOnly), limited: false }];
    if (s.vehicles && PLATE_CHECK_ROLES.includes(role)) return [{ ...s, plateOnly: true, limited: true }];
    return [];
  });
  const searched = allowed.map((s) => (s.plateOnly ? `${s.label} (plate number only)` : s.label));

  const query = text.trim().slice(0, 100);
  if (query.length < SEARCH_MIN_LENGTH) return { searched, results: [] };
  const parsed = parse(query);

  const results = await Promise.all(
    allowed.map(async (s) => {
      // One extra, to know whether the list was cut off.
      const found = await s.find({ ...parsed, plateOnly: s.plateOnly }, role, PER_SECTION + 1);
      return {
        label: s.label,
        hits: found.slice(0, PER_SECTION).map(({ publicHref, ...hit }): SearchHit =>
          s.limited ? { ...hit, href: publicHref } : hit,
        ),
        more: found.length > PER_SECTION,
      };
    }),
  );

  return { searched, results: results.filter((r) => r.hits.length > 0) };
}
