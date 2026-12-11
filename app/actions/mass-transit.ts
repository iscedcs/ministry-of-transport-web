"use server";

/**
 * Mass Transit & Fleet Operator Server Actions — Ministry of Transport Platform
 * Reference: docs/EPICS.md EPIC-003 (STORY-040 to STORY-051)
 * Functional Requirements: FR-020 through FR-030
 *
 * Workflow:
 *  External Applicant → submits fleet application (min 5 vehicles, FR-020/021)
 *  Commissioner/PS → endorses application → routes for terminal inspection
 *  HOD Parks/Revalidation → schedules terminal/depot inspection (5 working day SLA, FR-023)
 *  Field Inspector → submits terminal inspection report
 *  Commissioner/PS → approves branding scheme (FR-025)
 *  Commissioner/PS → issues Permit to Operate Certificate (FR-027)
 *  Finance Officer → records application fee (FR-024) + monthly payments (FR-030)
 *  Commissioner/PS → generates unique QR codes per vehicle (FR-026)
 *  Commissioner/PS → issues driver proficiency cards (FR-029)
 *  Fleet Operator → submits fleet change notifications (FR-028)
 *  Annual renewal → permit renewal workflow (FR-027 annual)
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { INCLUDING_DEACTIVATED } from "@/lib/deactivation-filter";
import { nextParkIds, terminalDesignation } from "@/lib/park-id";
import { isRevalidation } from "@/lib/application-type";
import { createRevalidationFromApplication } from "@/lib/revalidation-from-application";
import { SCHEDULE_ROLES } from "@/lib/workflow-roles";
import { getNumberSetting } from "@/lib/system-config";
import { sendInspectionApprovalNotification } from "@/lib/email";
import {
  requireAuth,
  requireRole,
  canScheduleInspections,
  canIssuePermits,
} from "@/lib/auth";
import { inspectionScheduleSchema } from "@/lib/validation-schemas";
import type { ActionResult } from "@/lib/server-actions-pattern";
import { checkDuplicatePlateNumber } from "@/lib/plate-validation";
import { recordStickerEvents, stickerChange } from "@/lib/sticker-ledger";

// ==================== SHARED SCHEMAS ====================

// Simplified vehicle type declaration (only type + count during initial registration)
const vehicleTypeCountSchema = z.object({
  type: z.enum(["BUS", "MINIBUS", "TRUCK", "LIGHT_COMMERCIAL", "TANKER"]),
  count: z.number().int().min(1, "At least 1 vehicle required per type"),
});

// Full vehicle details (submitted after application is approved)
const vehicleDetailSchema = z.object({
  registrationNumber: z.string().min(1, "Registration number required"),
  vehicleType: z.enum([
    "BUS",
    "MINIBUS",
    "TRUCK",
    "LIGHT_COMMERCIAL",
    "TANKER",
  ]),
  make: z.string().min(1, "Vehicle make required"),
  model: z.string().min(1, "Vehicle model required"),
  engineNumber: z.string().min(1, "Engine number required"),
  chassisNumber: z.string().min(1, "Chassis number required"),
  stickerNumber: z.string().optional(),
  routesServed: z.string().optional(),
  roadworthinessExpiry: z.string().optional(),
});

// Terminal/Depot manager details
const terminalSchema = z.object({
  locationAddress: z.string().min(10, "Terminal address required").max(500),
  gpsCoordinates: z.string().optional(),
  managerName: z.string().min(3, "Manager name required"),
  managerPhone: z.string().min(10, "Manager phone required"),
  managerEmail: z.string().email("Invalid manager email"),
  managerResidentialAddress: z
    .string()
    .min(10, "Manager address required")
    .max(500),
  // Every site is certificated separately, whether it is declared on the
  // first application or added later — the company certificate covers none
  // of them.
  businessPremisesCertNo: z
    .string()
    .min(3, "Business premises certificate number required"),
  businessPremisesCertDocId: z
    .string()
    .min(1, "Business premises certificate document required"),
});

const fleetCompanySchema = z.object({
  companyName: z.string().min(3, "Company name required").max(100),
  contactPerson: z.string().min(3, "Contact person required").max(100),
  contactEmail: z.string().email("Invalid email address"),
  contactPhone: z.string().min(10, "Phone number required"),
  cacNumber: z.string().min(3, "CAC number required"),
  asinNumber: z.string().min(5, "ASIN number required"),
  businessPremisesCert: z.string().optional(),
  ansaaRegistration: z.string().optional(),
  // Optional, like the facility photographs. An operator who does not have a
  // document to hand submits without it and supplies it later; the Ministry
  // still has to see it before approval, which is where the requirement now
  // sits rather than at the front door.
  cacDocumentId: z.string().optional().or(z.literal("")),
  landOwnershipDocId: z.string().optional().or(z.literal("")),
  corporateAsinDocumentId: z.string().optional().or(z.literal("")),

  // Facility photographs for the terminal. Optional on the schema so an
  // application already in flight is not invalidated; the form requires them.
  toiletPhotoId: z.string().optional(),
  waitingAreaPhotoId: z.string().optional(),
  signagePhotoId: z.string().optional(),
  waterFacilityPhotoId: z.string().optional(),
  cctvPhotoId: z.string().optional(),
});

/**
 * The same company details, captured by an Enumerator in the field.
 *
 * Only the operator's contact details are relaxed. The agent is standing at
 * the terminal and often cannot get them; the Ministry fills them in later.
 * Everything else — company name, CAC, ASIN, the documents — is unchanged.
 */
const fleetCompanyFieldCaptureSchema = fleetCompanySchema.partial({
  contactPerson: true,
  contactEmail: true,
  contactPhone: true,
});

// ==================== APPLICATION (FR-020 / FR-021 / FR-022, STORY-041) ====================

/**
 * FR-020/FR-021: External applicant submits fleet registration application.
 * Now simplified: only asks for company details, terminal location/manager, and vehicle types + counts.
 * Full vehicle details are collected AFTER approval via VehicleSubmissionRequest.
 */
export async function submitFleetApplication(
  prevState:
    | ActionResult<{ companyId: string; isRevalidation?: boolean }>
    | undefined,
  formData: FormData,
): Promise<ActionResult<{ companyId: string; isRevalidation?: boolean }>> {
  const session = await requireRole(["EXTERNAL_APPLICANT", "ENUMERATOR"]);

  // Parse vehicle counts (simplified: just type + count)
  const vehicleCountsRaw = formData.get("vehicleTypesJson") as string;
  let vehicleCounts: unknown[];
  try {
    vehicleCounts = JSON.parse(vehicleCountsRaw);
    if (!Array.isArray(vehicleCounts) || vehicleCounts.length === 0) {
      return {
        success: false,
        error: "Please specify at least one vehicle type.",
      };
    }

    // Validate each entry and calculate total
    let totalVehicles = 0;
    for (const vc of vehicleCounts) {
      const parsed = vehicleTypeCountSchema.safeParse(vc);
      if (!parsed.success) {
        return {
          success: false,
          error: `Vehicle entry invalid: ${parsed.error.issues[0].message}`,
        };
      }
      totalVehicles += parsed.data.count;
    }

    if (totalVehicles < 5) {
      return {
        success: false,
        error: "Minimum 5 vehicles required in total (FR-021).",
      };
    }
  } catch {
    return {
      success: false,
      error: "Invalid vehicle count data.",
    };
  }

  // Parse terminals (multiple terminals, each with manager)
  const terminalsRaw = formData.get("terminalsJson") as string;
  let terminals: unknown[];
  try {
    terminals = JSON.parse(terminalsRaw);
    if (!Array.isArray(terminals) || terminals.length === 0) {
      return {
        success: false,
        error: "At least one terminal is required.",
      };
    }

    // Validate each terminal
    for (const terminal of terminals) {
      const parsed = terminalSchema.safeParse(terminal);
      if (!parsed.success) {
        return {
          success: false,
          error: `Terminal validation failed: ${parsed.error.issues[0].message}`,
        };
      }
    }
  } catch {
    return {
      success: false,
      error: "Invalid terminals data.",
    };
  }

  // Validate company details
  const isFieldCapture = session.role === "ENUMERATOR";
  const blankToUndefined = (v: FormDataEntryValue | null) =>
    typeof v === "string" && v.trim() === "" ? undefined : v;

  const companyParsed = (
    isFieldCapture ? fleetCompanyFieldCaptureSchema : fleetCompanySchema
  ).safeParse({
    companyName: formData.get("companyName"),
    contactPerson: blankToUndefined(formData.get("contactPerson")),
    contactEmail: blankToUndefined(formData.get("contactEmail")),
    contactPhone: blankToUndefined(formData.get("contactPhone")),
    cacNumber: formData.get("cacNumber"),
    asinNumber: formData.get("asinNumber"),
    businessPremisesCert: formData.get("businessPremisesCert") || undefined,
    ansaaRegistration: formData.get("ansaaRegistration") || undefined,
    cacDocumentId: formData.get("cacDocumentId"),
    landOwnershipDocId: formData.get("landOwnershipDocId"),
    corporateAsinDocumentId: formData.get("corporateAsinDocumentId"),
    toiletPhotoId: formData.get("toiletPhotoId"),
    waitingAreaPhotoId: formData.get("waitingAreaPhotoId"),
    signagePhotoId: formData.get("signagePhotoId"),
    waterFacilityPhotoId: formData.get("waterFacilityPhotoId"),
    cctvPhotoId: formData.get("cctvPhotoId"),
  });

  if (!companyParsed.success) {
    return { success: false, error: companyParsed.error.issues[0].message };
  }

  const companyData = companyParsed.data;

  // What the operator says the terminal has. Every item is optional, so an
  // absent key means "not claimed" rather than "does not exist" — the
  // inspection is what settles it either way.
  let facilitiesDeclared: Record<string, boolean> | undefined;
  const facilitiesRaw = formData.get("facilitiesJson");
  if (typeof facilitiesRaw === "string" && facilitiesRaw.trim() !== "") {
    try {
      const parsed = JSON.parse(facilitiesRaw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        facilitiesDeclared = Object.fromEntries(
          Object.entries(parsed as Record<string, unknown>)
            .filter(([, v]) => typeof v === "boolean")
            .map(([k, v]) => [k, v as boolean]),
        );
      }
    } catch {
      // A malformed list is not worth failing an application over; the
      // inspection records what is actually there.
    }
  }

  /**
   * Sections F and G, as declared.
   *
   * "" means the question was put and not answered, which is NOT the same as
   * "No" and must stay null all the way to the checklist, where it reads
   * "Not stated".
   */
  const tri = (v: unknown) => (v === "YES" ? true : v === "NO" ? false : null);
  const num = (v: unknown) => {
    const n = Number(String(v ?? "").trim());
    return String(v ?? "").trim() === "" || !Number.isFinite(n) || n < 0
      ? null
      : Math.round(n);
  };
  const text = (v: unknown) => {
    const t = String(v ?? "").trim();
    return t === "" ? null : t;
  };

  let declaredSections: Record<string, unknown> = {};
  const complianceRaw = formData.get("complianceJson");
  if (typeof complianceRaw === "string" && complianceRaw.trim() !== "") {
    try {
      const c = JSON.parse(complianceRaw) as Record<string, unknown>;
      declaredSections = {
        maintainsManifest: tri(c.maintainsManifest),
        operatorsRegistered: tri(c.operatorsRegistered),
        paymentsUpToDate: tri(c.paymentsUpToDate),
        safetySignages: tri(c.safetySignages),
        pendingSanctions: tri(c.pendingSanctions),
        sanctionDetails: text(c.sanctionDetails),
        managementStaffCount: num(c.managementStaffCount),
        adminStaffCount: num(c.adminStaffCount),
        securityStaffCount: num(c.securityStaffCount),
        otherStaffCount: num(c.otherStaffCount),
        securityArrangement: text(c.securityArrangement),
        operationalStatus: text(c.operationalStatus),
        dailyVehiclesCount: text(c.dailyVehiclesCount),
      };
    } catch {
      // A malformed payload is not worth failing an application over; the
      // inspection records what is actually there.
    }
  }

  // Check for duplicate CAC or ASIN
  const [existingCac, existingAsin] = await Promise.all([
    db.massTransitCompany.findUnique({
      where: { cacNumber: companyData.cacNumber },
      select: { id: true },
    }),
    db.massTransitCompany.findUnique({
      where: { asinNumber: companyData.asinNumber },
      select: { id: true },
    }),
  ]);

  if (existingCac) {
    return {
      success: false,
      error: "A fleet application with this CAC number already exists.",
    };
  }
  if (existingAsin) {
    return {
      success: false,
      error: "A fleet application with this ASIN number already exists.",
    };
  }

  // A mass transit operator renewing an existing approval completes this
  // same form — there is no separate revalidation form and we are not
  // building one — and the submission goes to the revalidation queue.
  if (isRevalidation(formData.get("applicationType"))) {
    const seeded = await createRevalidationFromApplication({
      serviceCategory: "MASS_TRANSIT",
      parkName: companyData.companyName,
      ownerName: companyData.companyName,
      asinNumber: companyData.asinNumber,
      applicantUserId: isFieldCapture ? null : session.userId,
      cacRegistrationNumber: companyData.cacNumber,
      representativeName: companyData.contactPerson ?? null,
      phoneNumber: companyData.contactPhone ?? null,
      emailAddress: companyData.contactEmail ?? null,
      physicalLocation:
        (terminals[0] as { locationAddress?: string } | undefined)
          ?.locationAddress ?? null,
      existingApprovalNum:
        (formData.get("existingApprovalNum") as string)?.trim() || null,
      existingApprovalBasis:
        (formData.get("existingApprovalBasis") as string)?.trim() || null,
      facilitiesAvailable: facilitiesDeclared,
    });
    if (!seeded.success) return { success: false, error: seeded.error };

    revalidatePath("/revalidation");
    return {
      success: true,
      data: { companyId: seeded.data.revalidationId, isRevalidation: true },
    };
  }

  const company = await db.$transaction(async (tx) => {
    // Create company
    const co = await tx.massTransitCompany.create({
      data: {
        companyName: companyData.companyName,
        // Null rather than "" so an unfilled owner reads as absent, which is
        // what the completion panel and the dashboards test for.
        contactPerson: companyData.contactPerson || null,
        contactEmail: companyData.contactEmail || null,
        contactPhone: companyData.contactPhone || null,
        contactUserId: isFieldCapture ? null : session.userId,
        capturedByUserId: isFieldCapture ? session.userId : null,
        cacNumber: companyData.cacNumber,
        asinNumber: companyData.asinNumber,
        businessPremisesCert: companyData.businessPremisesCert,
        ansaaRegistration: companyData.ansaaRegistration,
        cacDocumentId: companyData.cacDocumentId,
        landOwnershipDocId: companyData.landOwnershipDocId,
        corporateAsinDocumentId: companyData.corporateAsinDocumentId,
        facilitiesAvailable: facilitiesDeclared,
        toiletPhotoId: companyData.toiletPhotoId || null,
        waitingAreaPhotoId: companyData.waitingAreaPhotoId || null,
        signagePhotoId: companyData.signagePhotoId || null,
        waterFacilityPhotoId: companyData.waterFacilityPhotoId || null,
        cctvPhotoId: companyData.cctvPhotoId || null,
        // A field capture goes straight to the HOD queue; the owner details are
        // completed afterwards by the HOD, not before submission.
        applicationStatus: "SUBMITTED",
        currentFleetSize: vehicleCounts.reduce((sum: number, vc: unknown) => {
          const parsed = vehicleTypeCountSchema.safeParse(vc);
          return sum + (parsed.success ? parsed.data.count : 0);
        }, 0),
      },
      select: { id: true },
    });

    // Create terminals with manager details (one per terminal).
    //
    // terminalNumber is assigned here rather than left to its default of 1.
    // Every terminal on a multi-terminal application was being created as
    // number 1, which meant they all designated as "TERMINAL ONE" on their
    // certificates, all took the same /T1 permit suffix, and a terminal added
    // later computed its number from that broken maximum.
    for (const [index, terminalData] of terminals.entries()) {
      const td = terminalData as any;
      await tx.terminal.create({
        data: {
          companyId: co.id,
          terminalNumber: index + 1,
          locationAddress: td.locationAddress,
          gpsCoordinates: td.gpsCoordinates || null,
          managerName: td.managerName,
          managerPhone: td.managerPhone,
          managerEmail: td.managerEmail,
          managerResidentialAddress: td.managerResidentialAddress,
          businessPremisesCertNo: td.businessPremisesCertNo,
          businessPremisesCertDocId: td.businessPremisesCertDocId,
          // The inspection checklist reads the TERMINAL, so what was declared
          // on the application is copied onto each one. Without this the
          // inspector saw "Not declared" beside every facility the operator
          // had just ticked.
          facilitiesAvailable: facilitiesDeclared ?? undefined,
          ...declaredSections,
        },
      });
    }

    // Create vehicle submission request for later detailed submission
    await tx.vehicleSubmissionRequest.create({
      data: {
        companyId: co.id,
        vehicleCount: vehicleCounts.reduce((sum: number, vc: unknown) => {
          const parsed = vehicleTypeCountSchema.safeParse(vc);
          return sum + (parsed.success ? parsed.data.count : 0);
        }, 0),
        status: "PENDING",
        requestedByUser: session.userId, // Initially the applicant themselves
      },
    });

    // Audit log
    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "FLEET_APPLICATION_SUBMITTED",
        entityType: "MASS_TRANSIT",
        entityId: co.id,
        changeDescription: `Fleet application submitted for ${companyData.companyName} with ${vehicleCounts.reduce((sum: number, vc: any) => sum + (vc.count || 0), 0)} vehicles`,
      },
    });

    return co;
  });

  revalidatePath("/fleet-operators");
  return { success: true, data: { companyId: company.id } };
}

// ==================== LISTING & FETCHING (STORY-051) ====================

export type FleetApplicationListItem = {
  id: string;
  companyName: string;
  contactPerson: string | null;
  contactPhone: string | null;
  applicationStatus: string;
  permitStatus: string | null;
  currentFleetSize: number;
  minFleetSize: number;
  _count?: {
    vehicles: number;
  };
  /** Declared / submitted from the latest submission request. */
  vehicleSubmissionReqs: {
    vehicleCount: number;
    _count: { vehicles: number };
  }[];
  appliedAt: Date;
  permitExpiresAt: Date | null;
};

/**
 * List fleet applications — filtered by role:
 *  - EXTERNAL_APPLICANT: own companies only
 *  - All staff roles: all companies
 */
export async function listFleetApplications(filters?: {
  status?: string;
  /** Companies with a later-added terminal at this status. */
  terminalStatus?: string;
  search?: string;
  page?: number;
  limit?: number;
  /** Enumerator only: limit the list to records this officer captured. */
  mine?: boolean;
}): Promise<
  ActionResult<{ companies: FleetApplicationListItem[]; total: number }>
> {
  const session = await requireAuth();

  const page = filters?.page ?? 1;
  const limit = filters?.limit ?? 20;
  const skip = (page - 1) * limit;

  const where: Record<string, any> = {};

  if (session.role === "EXTERNAL_APPLICANT") {
    where.contactUserId = session.userId;
  }

  // See listMotorParks: an Enumerator needs to find their own captures.
  if (filters?.mine && session.role === "ENUMERATOR") {
    where.capturedByUserId = session.userId;
  }

  if (filters?.status && filters.status !== "ALL") {
    where.applicationStatus = filters.status;
  }

  if (filters?.terminalStatus) {
    where.terminals = {
      some: {
        addedAt: { not: null },
        motorParkId: null,
        applicationStatus: filters.terminalStatus,
      },
    };
  }

  if (filters?.search) {
    where.OR = [
      { companyName: { contains: filters.search, mode: "insensitive" } },
      { cacNumber: { contains: filters.search, mode: "insensitive" } },
    ];
  }

  const [companies, total] = await Promise.all([
    db.massTransitCompany.findMany({
      where,
      skip,
      take: limit,
      orderBy: { appliedAt: "desc" },
      select: {
        id: true,
        companyName: true,
        contactPerson: true,
        contactPhone: true,
        applicationStatus: true,
        permitStatus: true,
        currentFleetSize: true,
        minFleetSize: true,
        appliedAt: true,
        permitExpiresAt: true,
        _count: {
          select: {
            vehicles: { where: { removedAt: null } },
          },
        },
        // currentFleetSize and minFleetSize are separately maintained counters
        // that drift. The submission request is what the operator's own screen
        // counts against, so the Ministry reads the same numbers.
        vehicleSubmissionReqs: {
          orderBy: { requestedAt: "desc" },
          take: 1,
          select: {
            vehicleCount: true,
            _count: { select: { vehicles: true } },
          },
        },
      },
    }),
    db.massTransitCompany.count({ where }),
  ]);

  return { success: true, data: { companies, total } };
}

export type TransitDocument = {
  id: string;
  fileName: string;
  fileUrl: string;
  verifiedAt?: Date | null;
  verifiedByUserId?: string | null;
  verificationNotes?: string | null;
  reviews?: {
    id: string;
    reviewedByUserId: string;
    reviewerName: string;
    reviewerRole: string;
    notes: string | null;
    isApproved: boolean;
    reviewedAt: Date;
  }[];
};

export type FleetApplicationDetail = {
  id: string;
  companyName: string;
  contactPerson: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  cacNumber: string | null;
  asinNumber: string | null;
  businessPremisesCert: string | null;
  ansaaRegistration: string | null;
  approvedColour: string | null;
  cacDocumentId: string | null;
  landOwnershipDocId: string | null;
  corporateAsinDocumentId: string | null;
  documents?: {
    cac?: TransitDocument;
    land?: TransitDocument;
    asin?: TransitDocument;
  };
  terminals: {
    id: string;
    locationAddress: string;
    gpsCoordinates: string | null;
    managerName: string;
    managerPhone: string;
    managerEmail: string;
    managerResidentialAddress: string;
  }[];
  currentFleetSize: number;
  monthlyLevyAmount: number | null;
  previousMonthlyFeeAmount: number | null;
  effectiveFrom: Date | null;
  requiredFacilities: string | null;
  assessedFeeAmount: number | null;
  psRecommendationNotes: string | null;
  applicationStatus: string;
  permitStatus: string | null;
  permitNumber: string | null;
  permitIssuedAt: Date | null;
  permitExpiresAt: Date | null;
  permitDocumentUrl: string | null;
  terminalInspectionDueAt: Date | null;
  lastRevalidatedAt: Date | null;
  nextRevalidationDue: Date | null;
  appliedAt: Date;
  hodApprovedAt: Date | null;
  psApprovedAt: Date | null;
  commissionerApprovedAt: Date | null;
  approvedAt: Date | null;
  approvedByUserId: string | null;
  applicant: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
  } | null;
  vehicles: {
    id: string;
    registrationNumber: string;
    vehicleType: string;
    make: string;
    model: string;
    engineNumber: string;
    chassisNumber: string;
    stickerNumber: string | null;
    routesServed: string | null;
    roadworthinessExpiry: Date | null;
    status: string;
    qrCodeId: string | null;
    qrCodeGeneratedAt: Date | null;
    addedAt: Date;
    removedAt: Date | null;
  }[];
  drivers: {
    id: string;
    fullName: string;
    licenseNumber: string;
    phoneNumber: string;
    proficiencyCardId: string | null;
    proficiencyCardExpiry: Date | null;
    isActive: boolean;
  }[];
  inspections: {
    id: string;
    inspectionType: string;
    status: string;
    scheduledDate: Date;
    completedAt: Date | null;
    overallAssessment: string | null;
    recommendedAction: string | null;
    /** Item-by-item verification recorded on site. */
    inspectionChecklist: unknown;
    /** Photographs taken at the terminal. */
    evidenceUrls: unknown;
    assignedTo: { firstName: string; lastName: string };
  }[];
  /** True when a COMPLETED TRANSIT_REGISTRATION payment exists for this company. */
  registrationFeePaid: boolean;
};

/**
 * Get full fleet application detail.
 * RLS enforced — external applicants can only view their own company.
 */
export async function getFleetApplication(
  companyId: string,
): Promise<ActionResult<FleetApplicationDetail>> {
  const session = await requireAuth();

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: {
      id: true,
      companyName: true,
      contactPerson: true,
      contactEmail: true,
      contactPhone: true,
      cacNumber: true,
      asinNumber: true,
      businessPremisesCert: true,
      ansaaRegistration: true,
      approvedColour: true,
      cacDocumentId: true,
      landOwnershipDocId: true,
      corporateAsinDocumentId: true,
      currentFleetSize: true,
      monthlyLevyAmount: true,
      previousMonthlyFeeAmount: true,
      effectiveFrom: true,
      requiredFacilities: true,
      assessedFeeAmount: true,
      psRecommendationNotes: true,
      applicationStatus: true,
      permitStatus: true,
      permitNumber: true,
      permitIssuedAt: true,
      permitExpiresAt: true,
      permitDocumentUrl: true,
      terminalInspectionDueAt: true,
      lastRevalidatedAt: true,
      nextRevalidationDue: true,
      appliedAt: true,
      hodApprovedAt: true,
      psApprovedAt: true,
      commissionerApprovedAt: true,
      approvedAt: true,
      approvedByUserId: true,
      terminals: {
        select: {
          id: true,
          locationAddress: true,
          gpsCoordinates: true,
          managerName: true,
          managerPhone: true,
          managerEmail: true,
          managerResidentialAddress: true,
        },
      },
      applicant: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
      vehicles: {
        select: {
          id: true,
          registrationNumber: true,
          vehicleType: true,
          make: true,
          model: true,
          engineNumber: true,
          chassisNumber: true,
          stickerNumber: true,
          routesServed: true,
          roadworthinessExpiry: true,
          status: true,
          qrCodeId: true,
          qrCodeGeneratedAt: true,
          addedAt: true,
          removedAt: true,
        },
        orderBy: { addedAt: "asc" },
        where: { removedAt: null },
      },
      drivers: {
        select: {
          id: true,
          fullName: true,
          licenseNumber: true,
          phoneNumber: true,
          proficiencyCardId: true,
          proficiencyCardExpiry: true,
          isActive: true,
        },
        orderBy: { addedAt: "asc" },
      },
    },
  });

  if (!company) return { success: false, error: "Fleet application not found" };

  if (
    session.role === "EXTERNAL_APPLICANT" &&
    company.applicant?.id !== session.userId
  ) {
    return { success: false, error: "Access denied" };
  }

  // Fetch inspections polymorphically (linkedEntityType = "MASS_TRANSIT")
  const inspections = await db.inspection.findMany({
    where: { linkedEntityType: "MASS_TRANSIT", linkedEntityId: companyId },
    select: {
      id: true,
      inspectionType: true,
      status: true,
      scheduledDate: true,
      completedAt: true,
      overallAssessment: true,
      recommendedAction: true,
      // Without these the HOD saw a recommendation with nothing behind it.
      inspectionChecklist: true,
      evidenceUrls: true,
      assignedTo: { select: { firstName: true, lastName: true } },
    },
    orderBy: { scheduledDate: "desc" },
  });

  const registrationPayment = await db.payment.findFirst({
    where: {
      linkedEntityType: "MASS_TRANSIT",
      linkedEntityId: companyId,
      status: "COMPLETED",
      paymentType: "TRANSIT_REGISTRATION",
    },
    select: { id: true },
  });

  // Fetch documents
  const docIds = [
    company.cacDocumentId,
    company.landOwnershipDocId,
    company.corporateAsinDocumentId,
  ].filter(Boolean) as string[];

  const docs = await db.document.findMany({
    where: { id: { in: docIds } },
    select: {
      id: true,
      fileName: true,
      fileUrl: true,
      verifiedAt: true,
      verifiedByUserId: true,
      verificationNotes: true,
      reviews: {
        select: {
          id: true,
          reviewedByUserId: true,
          reviewerName: true,
          reviewerRole: true,
          notes: true,
          isApproved: true,
          reviewedAt: true,
        },
        orderBy: { reviewedAt: "desc" },
      },
    },
  });

  const documents = {
    cac: docs.find((d) => d.id === company.cacDocumentId),
    land: docs.find((d) => d.id === company.landOwnershipDocId),
    asin: docs.find((d) => d.id === company.corporateAsinDocumentId),
  };

  const activeFleetCount = company.vehicles.length;

  // Auto-heal currentFleetSize if it has drifted or was over-incremented
  if (company.currentFleetSize !== activeFleetCount) {
    await db.massTransitCompany.update({
      where: { id: companyId },
      data: { currentFleetSize: activeFleetCount },
    });
  }

  return {
    success: true,
    data: {
      ...company,
      currentFleetSize: activeFleetCount,
      documents,
      inspections,
      registrationFeePaid: !!registrationPayment,
    },
  };
}

// ==================== VEHICLE MANAGEMENT (FR-022 / FR-028, STORY-042 / STORY-048) ====================

/**
 * FR-022/FR-028: Add a single vehicle to the fleet.
 * Accessible by EXTERNAL_APPLICANT (own company, any live application
 * status — only REJECTED / WAITLISTED / REVOKED freeze the fleet).
 */
export async function addVehicle(
  prevState: ActionResult<{ vehicleId: string }> | undefined,
  formData: FormData,
): Promise<ActionResult<{ vehicleId: string }>> {
  const session = await requireRole([
    "EXTERNAL_APPLICANT",
    "ENUMERATOR",
    "ADMIN",
    "SYSTEM_ADMIN",
    "HOD_TRANSPORT_OPS",
  ]);

  const companyId = formData.get("companyId") as string;
  if (!companyId) return { success: false, error: "Company ID required" };

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: {
      id: true,
      contactUserId: true,
      applicationStatus: true,
      currentFleetSize: true,
    },
  });

  if (!company) return { success: false, error: "Fleet application not found" };

  const isStaffOrEnumerator = [
    "ENUMERATOR",
    "ADMIN",
    "SYSTEM_ADMIN",
    "HOD_TRANSPORT_OPS",
  ].includes(session.role);

  if (!isStaffOrEnumerator && company.contactUserId !== session.userId) {
    return { success: false, error: "Access denied" };
  }

  // The owner may grow the fleet in any live state of the application — in
  // the review pipeline or after approval. Only a dead application freezes
  // the fleet; staff roles above may add regardless of status.
  if (
    !isStaffOrEnumerator &&
    ["REJECTED", "WAITLISTED", "REVOKED"].includes(company.applicationStatus)
  ) {
    return {
      success: false,
      error:
        "Vehicles cannot be added while the application is not active.",
    };
  }

  const parsed = vehicleDetailSchema.safeParse({
    registrationNumber: formData.get("registrationNumber"),
    vehicleType: formData.get("vehicleType"),
    make: formData.get("make"),
    model: formData.get("model"),
    engineNumber: formData.get("engineNumber"),
    chassisNumber: formData.get("chassisNumber"),
    stickerNumber: formData.get("stickerNumber") || undefined,
    routesServed: formData.get("routesServed") || undefined,
    roadworthinessExpiry: formData.get("roadworthinessExpiry") || undefined,
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0].message };
  }

  const v = parsed.data;

  const plateCheck = await checkDuplicatePlateNumber(v.registrationNumber);
  if (plateCheck.isTaken) {
    return {
      success: false,
      error:
        plateCheck.message ||
        "A vehicle with this registration number already exists.",
    };
  }

  const vehicle = await db.$transaction(async (tx) => {
    const veh = await tx.vehicle.create({
      data: {
        companyId,
        registrationNumber: v.registrationNumber,
        vehicleType: v.vehicleType,
        make: v.make,
        model: v.model,
        engineNumber: v.engineNumber,
        chassisNumber: v.chassisNumber,
        stickerNumber: v.stickerNumber?.trim() || null,
        routesServed: v.routesServed ?? null,
        roadworthinessExpiry: v.roadworthinessExpiry
          ? new Date(v.roadworthinessExpiry)
          : null,
        addedByUserId: session.userId,
      },
      select: { id: true },
    });

    await recordStickerEvents(
      tx,
      stickerChange("MASS_TRANSIT", veh.id, null, v.stickerNumber, session.userId),
    );

    const actualTotal = await tx.vehicle.count({
      where: { companyId, removedAt: null },
    });

    await tx.massTransitCompany.update({
      where: { id: companyId },
      data: { currentFleetSize: actualTotal },
    });

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "VEHICLE_ADDED",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: `Vehicle ${v.registrationNumber} added to fleet`,
      },
    });

    return veh;
  });

  revalidatePath("/fleet-operators");
  revalidatePath(`/fleet-operators/${companyId}`);
  return { success: true, data: { vehicleId: vehicle.id } };
}

/**
 * Attach or update physical QR sticker on a Mass Transit vehicle.
 * Accessible by ENUMERATOR, ADMIN, SYSTEM_ADMIN, HOD_TRANSPORT_OPS, HOD_PARKS_REVALIDATION.
 */
export async function attachStickerToVehicle(
  vehicleId: string,
  stickerNumber: string | null,
): Promise<ActionResult<{ vehicleId: string; stickerNumber: string | null }>> {
  const session = await requireRole([
    "ENUMERATOR",
    "ADMIN",
    "SYSTEM_ADMIN",
    "HOD_TRANSPORT_OPS",
    "HOD_PARKS_REVALIDATION",
  ]);

  const vehicle = await db.vehicle.findUnique({
    where: { id: vehicleId },
    select: {
      id: true,
      registrationNumber: true,
      companyId: true,
      stickerNumber: true,
    },
  });

  if (!vehicle) return { success: false, error: "Vehicle not found." };

  const cleanSticker = stickerNumber?.trim()
    ? stickerNumber.trim().toUpperCase()
    : null;

  await db.$transaction(async (tx) => {
    await tx.vehicle.update({
      where: { id: vehicleId },
      data: { stickerNumber: cleanSticker },
    });

    await recordStickerEvents(
      tx,
      stickerChange(
        "MASS_TRANSIT",
        vehicleId,
        vehicle.stickerNumber,
        cleanSticker,
        session.userId,
      ),
    );

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: cleanSticker
          ? "VEHICLE_STICKER_ATTACHED"
          : "VEHICLE_STICKER_REMOVED",
        entityType: "MASS_TRANSIT",
        entityId: vehicle.companyId,
        changeDescription: cleanSticker
          ? `Sticker ${cleanSticker} attached to vehicle ${vehicle.registrationNumber}`
          : `Sticker detached from vehicle ${vehicle.registrationNumber}`,
      },
    });
  });

  revalidatePath("/fleet-operators");
  revalidatePath(`/fleet-operators/${vehicle.companyId}`);
  revalidatePath("/admin/revalidation-queue");

  return { success: true, data: { vehicleId, stickerNumber: cleanSticker } };
}

/**
 * FR-028: Remove a vehicle from the fleet (soft delete — sets removedAt).
 * Minimum fleet size of 5 is enforced.
 */
export async function removeVehicle(
  prevState: ActionResult | undefined,
  formData: FormData,
): Promise<ActionResult> {
  const session = await requireRole(["EXTERNAL_APPLICANT"]);

  const vehicleId = formData.get("vehicleId") as string;
  const companyId = formData.get("companyId") as string;
  const removalReason = (formData.get("removalReason") as string) || "";

  if (!vehicleId || !companyId) {
    return { success: false, error: "Vehicle ID and Company ID required" };
  }

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: { id: true, contactUserId: true, currentFleetSize: true },
  });

  if (!company) return { success: false, error: "Fleet application not found" };
  if (company.contactUserId !== session.userId) {
    return { success: false, error: "Access denied" };
  }
  if (company.currentFleetSize <= 5) {
    return {
      success: false,
      error:
        "Cannot remove vehicle — fleet must maintain a minimum of 5 vehicles (FR-021).",
    };
  }

  await db.$transaction(async (tx) => {
    await tx.vehicle.update({
      where: { id: vehicleId },
      data: { removedAt: new Date(), status: "SUSPENDED" },
    });

    const actualTotal = await tx.vehicle.count({
      where: { companyId, removedAt: null },
    });

    await tx.massTransitCompany.update({
      where: { id: companyId },
      data: { currentFleetSize: actualTotal },
    });

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "VEHICLE_REMOVED",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: removalReason
          ? `Vehicle ${vehicleId} removed. Reason: ${removalReason}`
          : `Vehicle ${vehicleId} removed from fleet`,
      },
    });
  });

  revalidatePath("/fleet-operators");
  revalidatePath(`/fleet-operators/${companyId}`);
  return { success: true };
}

// ==================== CERTIFICATE TERMS ==================================

/**
 * Values the Ministry sets before the Commissioner signs the approval letter.
 *
 * These mirror the revalidation letter fields, so an officer moving between
 * the two modules deals with one form rather than two. Amounts are entered in
 * NAIRA and stored in kobo, matching the rest of the platform.
 */
export async function setFleetCertificateTerms(
  companyId: string,
  input: {
    monthlyFeeNaira?: string | number | null;
    previousMonthlyFeeNaira?: string | number | null;
    effectiveFrom?: string | null;
    requiredFacilities?: string | null;
  },
): Promise<ActionResult<{ companyId: string }>> {
  const session = await requireRole([
    // The HOD of Operations proposes, since they ran the inspection; every
    // subsequent reviewer may still adjust before the Commissioner signs.
    "HOD_TRANSPORT_OPS",
    "HOD_PARKS_REVALIDATION",
    "HOD_PARKS",
    "PERMANENT_SECRETARY",
    "COMMISSIONER",
    "SYSTEM_ADMIN",
  ]);

  const toKobo = (v: string | number | null | undefined) => {
    if (v === null || v === undefined || v === "") return null;
    const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
    if (!Number.isFinite(n) || n < 0) return undefined; // signals invalid
    return Math.round(n * 100);
  };

  const fee = toKobo(input.monthlyFeeNaira);
  const prevFee = toKobo(input.previousMonthlyFeeNaira);
  if (fee === undefined || prevFee === undefined) {
    return { success: false, error: "Enter a valid fee amount." };
  }

  const effectiveFrom = input.effectiveFrom
    ? new Date(input.effectiveFrom)
    : null;
  if (
    input.effectiveFrom &&
    (!effectiveFrom || Number.isNaN(effectiveFrom.getTime()))
  ) {
    return { success: false, error: "Enter a valid effective date." };
  }

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: { id: true, companyName: true },
  });
  if (!company) return { success: false, error: "Fleet operator not found." };

  await db.massTransitCompany.update({
    where: { id: companyId },
    data: {
      monthlyLevyAmount: fee,
      previousMonthlyFeeAmount: prevFee,
      effectiveFrom,
      requiredFacilities: input.requiredFacilities?.trim() || null,
    },
  });

  await db.auditLog.create({
    data: {
      performedByUserId: session.userId,
      action: "FLEET_CERTIFICATE_TERMS_SET",
      entityType: "MASS_TRANSIT",
      entityId: companyId,
      changeDescription:
        `Certificate terms set for ${company.companyName}` +
        (fee !== null ? ` — monthly fee ₦${(fee / 100).toLocaleString()}` : ""),
    },
  });

  revalidatePath(`/fleet-operators/${companyId}`);
  return { success: true, data: { companyId } };
}

// ==================== INSPECTION SCHEDULING (FR-023, STORY-045) ====================

/**
 * Schedule a mass transit terminal inspection - as a TEAM.
 *
 * Matches the revalidation flow (see scheduleRevalidationInspection):
 *
 *   - the HOD of Operations always attends and cannot be removed;
 *   - the team is 2 to 4 officers;
 *   - exactly one is the lead, and the lead must be on the team;
 *   - candidates come from the same seven inspector roles.
 *
 * Rescheduling replaces the previous team - the visit starts afresh, so any
 * findings, checklist and evidence from an earlier attempt are cleared.
 */
export async function scheduleTerminalInspection(
  prevState: ActionResult<{ inspectionId: string }> | undefined,
  formData: FormData,
): Promise<ActionResult<{ inspectionId: string }>> {
  const session = await requireRole([...SCHEDULE_ROLES]);

  if (!canScheduleInspections(session.role)) {
    return {
      success: false,
      error: "Insufficient permissions to schedule inspections",
    };
  }

  const companyId = formData.get("companyId") as string;
  const scheduledDateStr = formData.get("scheduledDate") as string;
  const leadId = (formData.get("leadId") as string) || "";
  const station = (formData.get("inspectorStationLocation") as string) || "";
  const inspectionType =
    (formData.get("inspectionType") as string) ?? "INITIAL";

  let memberIds: string[] = [];
  const membersRaw = formData.get("memberIds");
  if (typeof membersRaw === "string" && membersRaw.trim() !== "") {
    try {
      const parsed = JSON.parse(membersRaw);
      if (Array.isArray(parsed)) {
        memberIds = parsed.filter((x): x is string => typeof x === "string");
      }
    } catch {
      return { success: false, error: "Invalid team member payload." };
    }
  }

  if (!companyId) return { success: false, error: "Company ID required." };
  if (!scheduledDateStr)
    return { success: false, error: "Choose an inspection date." };

  const scheduledDate = new Date(scheduledDateStr);
  if (Number.isNaN(scheduledDate.getTime())) {
    return { success: false, error: "Enter a valid inspection date." };
  }
  if (scheduledDate <= new Date()) {
    return { success: false, error: "Inspection date must be in the future." };
  }

  // The HOD always attends, whether or not their own name was ticked.
  const team = Array.from(new Set([...memberIds, session.userId])).filter(
    Boolean,
  );
  const MIN_TEAM = 2;
  const MAX_TEAM = 4;

  if (team.length < MIN_TEAM) {
    return {
      success: false,
      error: `An inspection needs at least ${MIN_TEAM} officers - select at least one besides yourself.`,
    };
  }
  if (team.length > MAX_TEAM) {
    return {
      success: false,
      error: `An inspection team may hold at most ${MAX_TEAM} officers (you are counted automatically).`,
    };
  }
  if (!leadId) {
    return { success: false, error: "Name a lead inspector." };
  }
  if (!team.includes(leadId)) {
    return {
      success: false,
      error: "The lead inspector must be one of the selected officers.",
    };
  }

  const foundCount = await db.user.count({
    where: { id: { in: team }, isActive: true },
  });
  if (foundCount !== team.length) {
    return {
      success: false,
      error: "One or more selected officers are invalid.",
    };
  }

  const data = {
    linkedEntityType: "MASS_TRANSIT" as const,
    linkedEntityId: companyId,
    inspectionType,
    scheduledDate,
    // Kept in step with the lead so existing "my inspections" queries work.
    assignedToUserId: leadId,
    inspectorStationLocation: station || undefined,
  };

  const company = await db.massTransitCompany.findUnique({
    where: { id: data.linkedEntityId },
    select: { id: true, applicationStatus: true, companyName: true },
  });

  if (!company) return { success: false, error: "Fleet application not found" };

  const schedulableStatuses = [
    "SUBMITTED",
    "UNDER_REVIEW",
    "INSPECTION_COMPLETED",
  ];
  if (!schedulableStatuses.includes(company.applicationStatus)) {
    return {
      success: false,
      error: `Cannot schedule inspection — current status is ${company.applicationStatus}.`,
    };
  }

  // Calculate 5 working day SLA from scheduled date
  const dueDate = new Date(data.scheduledDate);
  let workingDaysAdded = 0;
  while (workingDaysAdded < 5) {
    dueDate.setDate(dueDate.getDate() + 1);
    const day = dueDate.getDay();
    if (day !== 0 && day !== 6) workingDaysAdded++;
  }

  const inspection = await db.$transaction(async (tx) => {
    // Replace any previous team on this company - rescheduling starts the
    // visit afresh, so a stale roster from an earlier attempt cannot mislead.
    // Rejected is the closest available terminal state.
    await tx.inspection.updateMany({
      where: {
        linkedEntityType: "MASS_TRANSIT",
        linkedEntityId: companyId,
        status: { notIn: ["COMPLETED"] },
      },
      data: { status: "REJECTED" },
    });

    const insp = await tx.inspection.create({
      data: {
        linkedEntityType: "MASS_TRANSIT",
        linkedEntityId: data.linkedEntityId,
        inspectionType: data.inspectionType,
        scheduledDate: data.scheduledDate,
        scheduledByUserId: session.userId,
        assignedToUserId: data.assignedToUserId,
        inspectorStationLocation: data.inspectorStationLocation,
        completedByUserId: session.userId, // placeholder - overwritten on completion
        // No PS pre-clearance of the schedule, matching revalidation. The
        // visit goes straight to the team.
        status: "SCHEDULED",
        leadUserId: leadId,
        teamMemberIds: team,
      },
      select: { id: true },
    });

    await tx.massTransitCompany.update({
      where: { id: data.linkedEntityId },
      data: {
        applicationStatus: "INSPECTION_SCHEDULED",
        terminalInspectionId: insp.id,
        terminalInspectionDueAt: dueDate,
      },
    });

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "TERMINAL_INSPECTION_SCHEDULED_PENDING_PS_APPROVAL",
        entityType: "MASS_TRANSIT",
        entityId: data.linkedEntityId,
        changeDescription: `Terminal inspection scheduled for ${company.companyName} on ${data.scheduledDate.toISOString().split("T")[0]} (Pending PS Approval). SLA due: ${dueDate.toISOString().split("T")[0]}`,
      },
    });

    return insp;
  });

  // Dispatch email notification to Permanent Secretary
  try {
    const [inspectorUser, schedulerUser] = await Promise.all([
      db.user.findUnique({
        where: { id: data.assignedToUserId },
        select: { firstName: true, lastName: true },
      }),
      db.user.findUnique({
        where: { id: session.userId },
        select: { firstName: true, lastName: true, role: true },
      }),
    ]);
    const inspectorName = inspectorUser
      ? `${inspectorUser.firstName} ${inspectorUser.lastName}`
      : "Assigned Inspector";
    const scheduledByName = schedulerUser
      ? `${schedulerUser.firstName} ${schedulerUser.lastName}`
      : `HOD (${session.role})`;

    await sendInspectionApprovalNotification({
      entityName: company.companyName,
      entityType: "Mass Transit Fleet",
      scheduledDate: data.scheduledDate,
      inspectorName,
      scheduledByName,
      entityUrl: `${process.env.NEXT_PUBLIC_APP_URL}/fleet-operators/${company.id}`,
    });
  } catch (emailErr) {
    console.error(
      "Failed to send PS email notification for terminal inspection:",
      emailErr,
    );
  }

  revalidatePath(`/fleet-operators/${data.linkedEntityId}`);
  revalidatePath("/fleet-operators");
  revalidatePath("/inspections");
  return { success: true, data: { inspectionId: inspection.id } };
}

/**
 * STORY-045: Field Inspector submits terminal/depot inspection report.
 * APPROVE/CONDITIONAL → INSPECTION_COMPLETED; REJECT → REJECTED.
 */
export async function submitTerminalInspectionReport(
  prevState: ActionResult | undefined,
  formData: FormData,
): Promise<ActionResult> {
  const session = await requireRole(["FIELD_INSPECTOR"]);

  const companyId = formData.get("companyId") as string;
  const inspectionId = formData.get("inspectionId") as string;
  const overallAssessment = (formData.get("overallAssessment") as string) || "";
  const recommendedAction = formData.get("recommendedAction") as string;

  // The checklist and the photographs are the substance of the report; the
  // free-text assessment on its own gave the HOD nothing specific to weigh.
  const parseJson = (v: FormDataEntryValue | null) => {
    if (typeof v !== "string" || !v) return null;
    try {
      return JSON.parse(v);
    } catch {
      return null;
    }
  };
  const checklist = parseJson(formData.get("checklist"));
  const evidenceUrls = parseJson(formData.get("evidenceUrls"));

  const unanswered = Array.isArray(checklist)
    ? checklist.filter(
        (i) =>
          !i ||
          typeof i !== "object" ||
          (i as { verified?: unknown }).verified == null,
      ).length
    : 0;
  if (unanswered > 0) {
    return {
      success: false,
      error: `${unanswered} checklist item(s) are unanswered.`,
    };
  }
  if (!Array.isArray(evidenceUrls) || evidenceUrls.length === 0) {
    return {
      success: false,
      error: "At least one site photograph must be attached.",
    };
  }

  if (!companyId || !inspectionId) {
    return {
      success: false,
      error: "Company ID and Inspection ID required",
    };
  }
  if (!["APPROVE", "REJECT", "CONDITIONAL"].includes(recommendedAction)) {
    return {
      success: false,
      error: "Recommended action must be APPROVE, REJECT, or CONDITIONAL",
    };
  }

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: { id: true, applicationStatus: true },
  });

  if (!company) return { success: false, error: "Fleet application not found" };

  const newStatus =
    recommendedAction === "REJECT" ? "REJECTED" : "PENDING_HOD_APPROVAL";

  await db.$transaction(async (tx) => {
    await tx.inspection.update({
      where: { id: inspectionId },
      data: {
        status: "COMPLETED",
        overallAssessment,
        recommendedAction,
        inspectionChecklist: checklist ?? undefined,
        evidenceUrls: evidenceUrls ?? undefined,
        completedAt: new Date(),
        completedByUserId: session.userId,
      },
    });

    await tx.massTransitCompany.update({
      where: { id: companyId },
      data: {
        applicationStatus: newStatus as Parameters<
          typeof tx.massTransitCompany.update
        >[0]["data"]["applicationStatus"],
      },
    });

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "TERMINAL_INSPECTION_COMPLETED",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: `Terminal inspection completed. Recommendation: ${recommendedAction}. ${overallAssessment.slice(0, 100)}`,
      },
    });
  });

  revalidatePath(`/fleet-operators/${companyId}`);
  revalidatePath("/fleet-operators");
  return { success: true };
}

// ==================== BRANDING APPROVAL (FR-025, STORY-044) ====================

/**
 * FR-025: Commissioner/PS approves brand colour for the fleet.
 * All vehicles in the fleet must bear one Ministry-approved colour.
 */
export async function approveBrandingScheme(
  prevState: ActionResult | undefined,
  formData: FormData,
): Promise<ActionResult> {
  const session = await requireAuth();

  if (!canIssuePermits(session.role)) {
    return {
      success: false,
      error:
        "Only Commissioner or Permanent Secretary can approve branding schemes",
    };
  }

  const companyId = formData.get("companyId") as string;
  const approvedColour = formData.get("approvedColour") as string;
  const brandingNotes = (formData.get("brandingNotes") as string) || "";

  if (!companyId) return { success: false, error: "Company ID required" };
  if (!approvedColour || !/^#[0-9A-Fa-f]{6}$/.test(approvedColour)) {
    return {
      success: false,
      error: "Valid hex colour code required (e.g. #FF5733)",
    };
  }

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: { id: true, applicationStatus: true, companyName: true },
  });

  if (!company) return { success: false, error: "Fleet application not found" };

  await db.$transaction(async (tx) => {
    await tx.massTransitCompany.update({
      where: { id: companyId },
      data: {
        approvedColour,
        applicationStatus: "PENDING_APPROVAL",
      },
    });

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "BRANDING_APPROVED",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: brandingNotes
          ? `Brand colour ${approvedColour} approved for ${company.companyName}. Notes: ${brandingNotes}`
          : `Brand colour ${approvedColour} approved for ${company.companyName}`,
      },
    });
  });

  revalidatePath(`/fleet-operators/${companyId}`);
  return { success: true };
}

// ==================== WORKFLOW APPROVALS (HOD Ops -> HOD Reval -> PS -> COMMISSIONER) ====================
//
// Terminals declared on the first application are a pack: they are inspected,
// then the company moves through this chain once, and the Commissioner's
// single approval turns the whole pack into parks. Terminals added later run
// their own chain in terminal-applications.ts.

async function companyStage(
  companyId: string,
  roles: string[],
  from: string,
  to: string,
  extra: (userId: string) => Record<string, unknown>,
  audit: { action: string; text: (name: string) => string },
): Promise<ActionResult> {
  await requireRole(roles as never);
  const session = await requireAuth();

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: { id: true, applicationStatus: true, companyName: true },
  });
  if (!company) return { success: false, error: "Fleet application not found" };
  if (company.applicationStatus !== from) {
    return {
      success: false,
      error: `This application is not at your stage (currently ${company.applicationStatus}).`,
    };
  }

  await db.$transaction(async (tx) => {
    await tx.massTransitCompany.update({
      where: { id: companyId },
      data: { applicationStatus: to as never, ...extra(session.userId) },
    });
    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: audit.action,
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: audit.text(company.companyName),
      },
    });
  });

  revalidatePath(`/fleet-operators/${companyId}`);
  revalidatePath("/fleet-operators");
  return { success: true };
}

/** HOD Operations records a written recommendation and forwards to HOD Revalidation. */
export async function hodOpsApproveFleetOperator(
  companyId: string,
  recommendation: string,
): Promise<ActionResult> {
  if (!recommendation?.trim()) {
    return { success: false, error: "A recommendation is required." };
  }
  return companyStage(
    companyId,
    ["HOD_TRANSPORT_OPS", "SYSTEM_ADMIN"],
    "INSPECTION_COMPLETED",
    "PENDING_HOD_APPROVAL",
    (userId) => ({
      hodOpsRecommendation: recommendation.trim(),
      hodOpsApprovedAt: new Date(),
      hodOpsApprovedByUserId: userId,
    }),
    {
      action: "HOD_OPS_APPROVED_FLEET_OPERATOR",
      text: (n) =>
        `HOD Operations recommended ${n}; forwarded to HOD Parks Revalidation`,
    },
  );
}

/** HOD Parks Revalidation reviews, then sends it to the PS. */
export async function hodApproveFleetOperator(
  companyId: string,
): Promise<ActionResult> {
  return companyStage(
    companyId,
    ["HOD_PARKS_REVALIDATION", "SYSTEM_ADMIN"],
    "PENDING_HOD_APPROVAL",
    "PENDING_PS_APPROVAL",
    () => ({ hodApprovedAt: new Date() }),
    {
      action: "HOD_APPROVED_FLEET_OPERATOR",
      text: (n) =>
        `HOD Parks Revalidation signed off ${n} to the Permanent Secretary`,
    },
  );
}

/** Permanent Secretary recommends to the Commissioner, optionally adjusting the levy. */
export async function psApproveFleetOperator(
  companyId: string,
  adjustedMonthlyLevy?: number,
  psRecommendationNotes?: string,
): Promise<ActionResult> {
  const current = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: { monthlyLevyAmount: true },
  });
  const amountInKobo =
    adjustedMonthlyLevy !== undefined && adjustedMonthlyLevy >= 0
      ? Math.round(adjustedMonthlyLevy * 100)
      : (current?.monthlyLevyAmount ?? null);
  return companyStage(
    companyId,
    ["PERMANENT_SECRETARY", "SYSTEM_ADMIN"],
    "PENDING_PS_APPROVAL",
    "PENDING_COMMISSIONER_APPROVAL",
    () => ({
      psApprovedAt: new Date(),
      monthlyLevyAmount: amountInKobo,
      psRecommendationNotes: psRecommendationNotes?.trim() || null,
    }),
    {
      action: "PS_APPROVED_FLEET_OPERATOR",
      text: (n) =>
        `Permanent Secretary submitted recommendation to Commissioner for ${n}`,
    },
  );
}

/**
 * Reject the whole application at whichever stage the caller holds. Every
 * terminal that is not yet a park is rejected with it; a mandatory reason is
 * recorded on the company and on each terminal.
 */
export async function rejectFleetOperator(
  companyId: string,
  reason: string,
): Promise<ActionResult> {
  if (!reason?.trim()) {
    return { success: false, error: "A reason is required." };
  }
  await requireRole([
    "HOD_TRANSPORT_OPS",
    "HOD_PARKS_REVALIDATION",
    "PERMANENT_SECRETARY",
    "COMMISSIONER",
    "SYSTEM_ADMIN",
  ]);
  const session = await requireAuth();

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: { applicationStatus: true, companyName: true },
  });
  if (!company) return { success: false, error: "Fleet application not found" };

  const stageRole: Record<string, string> = {
    INSPECTION_COMPLETED: "HOD_TRANSPORT_OPS",
    PENDING_HOD_APPROVAL: "HOD_PARKS_REVALIDATION",
    PENDING_PS_APPROVAL: "PERMANENT_SECRETARY",
    PENDING_COMMISSIONER_APPROVAL: "COMMISSIONER",
  };
  const owner = stageRole[company.applicationStatus];
  if (!owner) {
    return {
      success: false,
      error: `This application cannot be rejected from ${company.applicationStatus}.`,
    };
  }
  if (session.role !== "SYSTEM_ADMIN" && session.role !== owner) {
    return { success: false, error: "This application is not at your stage." };
  }

  const text = reason.trim();
  await db.$transaction([
    db.massTransitCompany.update({
      where: { id: companyId },
      data: {
        applicationStatus: "REJECTED",
        rejectionReason: text,
        hodOpsApprovedAt: null,
        hodApprovedAt: null,
        psApprovedAt: null,
      },
    }),
    db.terminal.updateMany({
      where: { companyId, motorParkId: null },
      data: { applicationStatus: "REJECTED", rejectionReason: text },
    }),
    db.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "FLEET_OPERATOR_REJECTED",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: `${session.role} rejected ${company.companyName} and all its pending terminals: ${text}`,
      },
    }),
  ]);

  revalidatePath(`/fleet-operators/${companyId}`);
  revalidatePath("/fleet-operators");
  return { success: true };
}

// ==================== PERMIT TO OPERATE (FR-027, STORY-049) ====================

/**
 * FR-027: Commissioner issues Permit to Operate Certificate.
 * Permit is annual (1-year expiry). Number format: MOT/PTO/YYYY/NNNN.
 */
export async function issuePermitToOperate(
  prevState: ActionResult<{ permitNumber: string }> | undefined,
  formData: FormData,
): Promise<ActionResult<{ permitNumber: string }>> {
  await requireRole(["COMMISSIONER", "SYSTEM_ADMIN"]);
  const session = await requireAuth();

  const companyId = formData.get("companyId") as string;
  const approvalNotes = (formData.get("approvalNotes") as string) || "";

  // Mass transit is approved either temporally or in full, exactly as a
  // revalidation is. The choice drives the wording on the letter and the
  // terminal certificates, the validity period, and the permit number.
  const approvalType =
    (formData.get("approvalType") as string) === "TEMPORAL"
      ? "TEMPORAL"
      : "PERMANENT";
  const isTemporal = approvalType === "TEMPORAL";

  if (!companyId) return { success: false, error: "Company ID required" };

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: {
      id: true,
      applicationStatus: true,
      companyName: true,
      contactPerson: true,
      contactPhone: true,
      contactEmail: true,
      contactUserId: true,
      asinNumber: true,
      cacNumber: true,
      monthlyLevyAmount: true,
      hodApprovedAt: true,
      psApprovedAt: true,
      toiletPhotoId: true,
      waitingAreaPhotoId: true,
      signagePhotoId: true,
      waterFacilityPhotoId: true,
      cctvPhotoId: true,
      landOwnershipDocId: true,
      cacDocumentId: true,
      corporateAsinDocumentId: true,
      terminals: {
        select: {
          id: true,
          terminalNumber: true,
          motorParkId: true,
          addedAt: true,
          applicationStatus: true,
          locationAddress: true,
          managerName: true,
          managerPhone: true,
          managerEmail: true,
          managerResidentialAddress: true,
          toiletPhotoId: true,
          waitingAreaPhotoId: true,
          signagePhotoId: true,
          waterFacilityPhotoId: true,
          cctvPhotoId: true,
        },
        orderBy: { terminalNumber: "asc" },
      },
    },
  });

  if (!company) return { success: false, error: "Fleet application not found" };

  if (company.applicationStatus !== "PENDING_COMMISSIONER_APPROVAL") {
    return {
      success: false,
      error: `Cannot issue permit — application is in status ${company.applicationStatus}. Permanent Secretary recommendation and approval must be completed first.`,
    };
  }

  // Every segment means something:
  //   ANS Anambra State · MOT Ministry of Transport
  //   MTC Mass Transit Company · MTT Mass Transit Temporal
  const year = new Date().getFullYear();
  const prefix = isTemporal ? "ANS-MOT-MTT" : "ANS-MOT-MTC";
  const count = await db.massTransitCompany.count({
    where: { permitNumber: { startsWith: `${prefix}-${year}/` }, ...INCLUDING_DEACTIVATED },
  });
  const permitNumber = `${prefix}-${year}/${String(count + 1).padStart(5, "0")}`;

  // How long the approval runs is a Ministry setting, not a constant.
  const validityMonths =
    (await getNumberSetting(
      isTemporal
        ? "masstransit.validity.temporalMonths"
        : "masstransit.validity.permanentMonths",
    )) || (isTemporal ? 6 : 12);

  const expiresAt = new Date();
  expiresAt.setMonth(expiresAt.getMonth() + validityMonths);

  const now = new Date();

  // The pack: terminals declared on the original application. Terminals added
  // later run their own chain and are never swept up here.
  const pendingTerminals = company.terminals.filter(
    (t) => !t.motorParkId && !t.addedAt && t.applicationStatus !== "REJECTED",
  );
  const parkIds = await nextParkIds(pendingTerminals.length);

  await db.$transaction(async (tx) => {
    await tx.massTransitCompany.update({
      where: { id: companyId },
      data: {
        applicationStatus: isTemporal ? "TEMPORAL_APPROVAL" : "APPROVED",
        permitStatus: "ACTIVE",
        permitNumber,
        permitIssuedAt: now,
        permitExpiresAt: expiresAt,
        nextRevalidationDue: expiresAt,
        approvedAt: now,
        commissionerApprovedAt: now,
        approvedByUserId: session.userId,
      },
    });

    for (const [i, terminal] of pendingTerminals.entries()) {
      const park = await tx.motorPark.create({
        data: {
          businessName: company.companyName,
          transportCompanyName: terminalDesignation(
            company.companyName,
            terminal.terminalNumber,
          ),
          streetAddress: terminal.locationAddress,
          lga: "",
          townCity: "",
          anssidNumber: `${company.asinNumber ?? company.id}-T${terminal.terminalNumber}`,
          cacRegistrationNumber: company.cacNumber,
          parkId: parkIds[i],
          contactUserId: company.contactUserId,
          contactPerson: terminal.managerName || company.contactPerson || "",
          contactPhone: terminal.managerPhone || company.contactPhone || "",
          contactEmail: terminal.managerEmail || company.contactEmail || "",
          managerResidentialAddress: terminal.managerResidentialAddress,
          landOwnershipDocId: company.landOwnershipDocId,
          cacDocumentId: company.cacDocumentId,
          corporateAsinDocumentId: company.corporateAsinDocumentId,
          toiletPhotoId: terminal.toiletPhotoId ?? company.toiletPhotoId,
          waitingAreaPhotoId:
            terminal.waitingAreaPhotoId ?? company.waitingAreaPhotoId,
          signagePhotoId: terminal.signagePhotoId ?? company.signagePhotoId,
          waterFacilityPhotoId:
            terminal.waterFacilityPhotoId ?? company.waterFacilityPhotoId,
          cctvPhotoId: terminal.cctvPhotoId ?? company.cctvPhotoId,
          applicationStatus: isTemporal ? "TEMPORAL_APPROVAL" : "APPROVED",
          permitStatus: "ACTIVE",
          permitNumber: `${permitNumber}/T${terminal.terminalNumber}`,
          permitIssuedAt: now,
          permitExpiresAt: expiresAt,
          nextRevalidationDue: expiresAt,
          monthlyLevyAmount: company.monthlyLevyAmount,
          approvedAt: now,
          approvedByUserId: session.userId,
          hodApprovedAt: company.hodApprovedAt,
          psApprovedAt: company.psApprovedAt,
          commissionerApprovedAt: now,
        },
        select: { id: true },
      });
      await tx.terminal.update({
        where: { id: terminal.id },
        data: {
          motorParkId: park.id,
          applicationStatus: isTemporal ? "TEMPORAL_APPROVAL" : "APPROVED",
          approvedAt: now,
          commissionerApprovedAt: now,
          approvedByUserId: session.userId,
        },
      });
    }

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: isTemporal
          ? "TEMPORAL_APPROVAL_ISSUED"
          : "PERMIT_TO_OPERATE_ISSUED",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: `${isTemporal ? "TEMPORAL" : "FULL"} approval granted. Permit: ${permitNumber}, valid ${validityMonths} months. ${pendingTerminals.length} terminal(s) registered as parks.${approvalNotes ? ` Notes: ${approvalNotes}` : ""}`,
      },
    });
  });

  revalidatePath(`/fleet-operators/${companyId}`);
  revalidatePath("/fleet-operators");
  revalidatePath("/motor-parks");
  revalidatePath("/ict-printing");
  return { success: true, data: { permitNumber } };
}

// ==================== QR CODE GENERATION (FR-026, STORY-047) ====================

/**
 * FR-026: Commissioner/PS generates unique QR code for a registered vehicle.
 * QR code data format: MOT/VEH/{vehicleId}/{registrationNumber}
 */
export async function generateVehicleQRCode(
  prevState: ActionResult<{ qrCodeId: string }> | undefined,
  formData: FormData,
): Promise<ActionResult<{ qrCodeId: string }>> {
  const session = await requireAuth();

  if (!canIssuePermits(session.role)) {
    return {
      success: false,
      error: "Only Commissioner or Permanent Secretary can generate QR codes",
    };
  }

  const vehicleId = formData.get("vehicleId") as string;
  const companyId = formData.get("companyId") as string;

  if (!vehicleId || !companyId) {
    return { success: false, error: "Vehicle ID and Company ID required" };
  }

  const vehicle = await db.vehicle.findUnique({
    where: { id: vehicleId },
    select: {
      id: true,
      registrationNumber: true,
      companyId: true,
      qrCodeId: true,
    },
  });

  if (!vehicle) return { success: false, error: "Vehicle not found" };
  if (vehicle.companyId !== companyId) {
    return {
      success: false,
      error: "Vehicle does not belong to this company",
    };
  }
  if (vehicle.qrCodeId) {
    return {
      success: false,
      error: "QR code already generated for this vehicle",
    };
  }

  const qrCodeData = `MOT/VEH/${vehicleId}/${vehicle.registrationNumber}`;
  const qrCodeImageUrl = `/api/qr/${vehicleId}`;

  const qrCode = await db.$transaction(async (tx) => {
    const qr = await tx.vehicleQRCode.create({
      data: {
        vehicleId,
        qrCodeData,
        qrCodeImageUrl,
        generatedAt: new Date(),
      },
      select: { id: true },
    });

    await tx.vehicle.update({
      where: { id: vehicleId },
      data: {
        qrCodeId: qr.id,
        qrCodeGeneratedAt: new Date(),
      },
    });

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "QR_CODE_GENERATED",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: `QR code generated for vehicle ${vehicle.registrationNumber}`,
      },
    });

    return qr;
  });

  revalidatePath(`/fleet-operators/${companyId}`);
  return { success: true, data: { qrCodeId: qrCode.id } };
}

// ==================== DRIVER PROFICIENCY CARDS (FR-029, STORY-043) ====================

/**
 * FR-029: Commissioner/PS issues driver proficiency card.
 * Card number format: MOT/DPC/YYYY/NNNNN. Annual expiry.
 */
export async function issueDriverProficiencyCard(
  prevState: ActionResult<{ cardNumber: string }> | undefined,
  formData: FormData,
): Promise<ActionResult<{ cardNumber: string }>> {
  const session = await requireAuth();

  if (!canIssuePermits(session.role)) {
    return {
      success: false,
      error: "Only Commissioner or Permanent Secretary can issue driver cards",
    };
  }

  const driverId = formData.get("driverId") as string;
  const companyId = formData.get("companyId") as string;

  if (!driverId || !companyId) {
    return { success: false, error: "Driver ID and Company ID required" };
  }

  const driver = await db.driver.findUnique({
    where: { id: driverId },
    select: {
      id: true,
      companyId: true,
      proficiencyCardId: true,
      fullName: true,
    },
  });

  if (!driver) return { success: false, error: "Driver not found" };
  if (driver.companyId !== companyId) {
    return {
      success: false,
      error: "Driver does not belong to this company",
    };
  }
  if (driver.proficiencyCardId) {
    return {
      success: false,
      error: "Driver already has a proficiency card",
    };
  }

  const year = new Date().getFullYear();
  const count = await db.driverProficiencyCard.count({
    where: { cardNumber: { startsWith: `MOT/DPC/${year}/` } },
  });
  const cardNumber = `MOT/DPC/${year}/${String(count + 1).padStart(5, "0")}`;

  const expiresAt = new Date();
  expiresAt.setFullYear(expiresAt.getFullYear() + 1);

  await db.$transaction(async (tx) => {
    const card = await tx.driverProficiencyCard.create({
      data: {
        cardNumber,
        issuedAt: new Date(),
        expiresAt: expiresAt,
        issuedByAuthority: "Anambra State Ministry of Transport",
      },
      select: { id: true },
    });

    await tx.driver.update({
      where: { id: driverId },
      data: {
        proficiencyCardId: card.id,
        proficiencyCardExpiry: expiresAt,
      },
    });

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "DRIVER_CARD_ISSUED",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: `Driver proficiency card ${cardNumber} issued to ${driver.fullName}`,
      },
    });
  });

  revalidatePath(`/fleet-operators/${companyId}`);
  return { success: true, data: { cardNumber } };
}

// ==================== ANNUAL RENEWAL (FR-027 annual, STORY-050) ====================

/**
 * FR-027 (annual): Initiate annual permit renewal for a fleet operator.
 * Resets application to SUBMITTED for new inspection cycle.
 */
export async function initiateAnnualRenewal(
  prevState: ActionResult | undefined,
  formData: FormData,
): Promise<ActionResult> {
  const session = await requireAuth();

  const allowedRoles = [
    "HOD_PARKS",
    "HOD_PARKS_REVALIDATION",
    "COMMISSIONER",
    "PERMANENT_SECRETARY",
  ];

  if (!allowedRoles.includes(session.role)) {
    return {
      success: false,
      error: "Insufficient permissions to initiate annual renewal",
    };
  }

  const companyId = formData.get("companyId") as string;
  if (!companyId) return { success: false, error: "Company ID required" };

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: {
      id: true,
      permitStatus: true,
      companyName: true,
      nextRevalidationDue: true,
    },
  });

  if (!company) return { success: false, error: "Fleet application not found" };
  if (company.permitStatus !== "ACTIVE") {
    return {
      success: false,
      error:
        "Annual renewal can only be initiated for companies with an ACTIVE permit",
    };
  }

  await db.$transaction(async (tx) => {
    await tx.massTransitCompany.update({
      where: { id: companyId },
      data: {
        applicationStatus: "SUBMITTED",
        lastRevalidatedAt: new Date(),
      },
    });

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "ANNUAL_RENEWAL_INITIATED",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        changeDescription: `Annual permit renewal initiated for ${company.companyName}`,
      },
    });
  });

  revalidatePath(`/fleet-operators/${companyId}`);
  revalidatePath("/fleet-operators");
  return { success: true };
}

// ==================== HELPERS ====================

/**
 * Get list of active Field Inspectors for assignment dropdown.
 */
export async function getFleetInspectors(): Promise<
  ActionResult<{ id: string; firstName: string; lastName: string }[]>
> {
  await requireAuth();

  const inspectors = await db.user.findMany({
    where: { role: "FIELD_INSPECTOR", isActive: true },
    select: { id: true, firstName: true, lastName: true },
    orderBy: { firstName: "asc" },
  });

  return { success: true, data: inspectors };
}

/**
 * Get fleet application status summary for dashboard.
 * For applicants: their own applications and pending vehicle submissions.
 * For staff: all applications.
 */
export type FleetStatusSummary = {
  total: number;
  submitted: number;
  underReview: number;
  pendingApproval: number;
  approved: number;
  rejected: number;
  pendingVehicleSubmission: number; // Awaiting vehicle detail submission
};

export async function getFleetStatusSummary(): Promise<
  ActionResult<FleetStatusSummary>
> {
  const session = await requireAuth();

  const userId =
    session.role === "EXTERNAL_APPLICANT" ? session.userId : undefined;

  const [statusCounts, pendingVehicleSubmissions] = await Promise.all([
    db.massTransitCompany.groupBy({
      by: ["applicationStatus"],
      where: userId ? { contactUserId: userId } : {},
      _count: { _all: true },
    }),
    db.vehicleSubmissionRequest.count({
      where: {
        company: userId ? { contactUserId: userId } : undefined,
        status: "PENDING",
      },
    }),
  ]);

  const counts = Object.fromEntries(
    statusCounts.map((s) => [s.applicationStatus, s._count._all]),
  );

  const total = statusCounts.reduce((sum, s) => sum + s._count._all, 0);

  return {
    success: true,
    data: {
      total,
      submitted: counts.SUBMITTED ?? 0,
      underReview: counts.UNDER_REVIEW ?? 0,
      pendingApproval: counts.PENDING_APPROVAL ?? 0,
      approved: counts.APPROVED ?? 0,
      rejected: counts.REJECTED ?? 0,
      pendingVehicleSubmission: pendingVehicleSubmissions,
    },
  };
}

// ==================== VEHICLE SUBMISSION (NEW WORKFLOW) ====================

/**
 * Get pending vehicle submission requests for an applicant.
 * Shows on their dashboard so they know they need to submit vehicle details.
 */
export async function getPendingVehicleSubmissionRequests(): Promise<
  ActionResult<
    Array<{
      id: string;
      companyId: string;
      companyName: string;
      vehicleCount: number;
      submittedCount: number;
      requestedAt: Date;
      vehicles: {
        id: string;
        registrationNumber: string;
        make: string;
        model: string;
        vehicleType: string;
      }[];
    }>
  >
> {
  const session = await requireRole(["EXTERNAL_APPLICANT"]);

  const requests = await db.vehicleSubmissionRequest.findMany({
    where: {
      company: { contactUserId: session.userId },
      status: "PENDING",
    },
    select: {
      id: true,
      companyId: true,
      vehicleCount: true,
      requestedAt: true,
      company: { select: { companyName: true } },
      vehicles: {
        select: {
          id: true,
          registrationNumber: true,
          make: true,
          model: true,
          vehicleType: true,
        },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { requestedAt: "desc" },
  });

  return {
    success: true,
    data: requests.map((r) => ({
      id: r.id,
      companyId: r.companyId,
      companyName: r.company.companyName,
      vehicleCount: r.vehicleCount,
      submittedCount: r.vehicles.length,
      requestedAt: r.requestedAt,
      vehicles: r.vehicles.map((v) => ({
        ...v,
        vehicleType: String(v.vehicleType),
      })),
    })),
  };
}

/**
 * Applicant submits vehicle details in response to a VehicleSubmissionRequest.
 * Receives an array of vehicles to submit for the requested count.
 */
/**
 * One vehicle at a time.
 *
 * The operator declares a fleet size, then adds vehicles as they are ready —
 * the outstanding count falls with each one (5 of 6, then 4 of 6). Requiring
 * all of them in a single submission meant an operator with six vehicles had
 * to hold every set of particulars before submitting anything.
 *
 * The request closes automatically once the declared number is reached.
 */
export async function addVehicleToSubmission(
  submissionRequestId: string,
  vehicle: unknown,
): Promise<
  ActionResult<{ submitted: number; declared: number; remaining: number }>
> {
  const session = await requireRole(["EXTERNAL_APPLICANT", "ENUMERATOR"]);

  const request = await db.vehicleSubmissionRequest.findUnique({
    where: { id: submissionRequestId },
    select: {
      id: true,
      companyId: true,
      vehicleCount: true,
      status: true,
      company: { select: { contactUserId: true } },
      _count: { select: { vehicles: true } },
    },
  });

  if (!request) {
    return { success: false, error: "Vehicle submission request not found." };
  }

  // An enumerator onboards on the operator's behalf; the operator may only
  // touch their own request.
  const isOwner = request.company.contactUserId === session.userId;
  if (!isOwner && session.role !== "ENUMERATOR") {
    return { success: false, error: "Unauthorized." };
  }

  if (request.status !== "PENDING") {
    return { success: false, error: "This request is no longer open." };
  }

  const submitted = request._count.vehicles;
  if (submitted >= request.vehicleCount) {
    return {
      success: false,
      error: `All ${request.vehicleCount} declared vehicles have already been submitted.`,
    };
  }

  const parsed = vehicleDetailSchema.safeParse(vehicle);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0].message };
  }
  const v = parsed.data;

  // Plate numbers are unique platform-wide
  const plateCheck = await checkDuplicatePlateNumber(v.registrationNumber);
  if (plateCheck.isTaken) {
    return {
      success: false,
      error:
        plateCheck.message ||
        `A vehicle with registration '${v.registrationNumber}' is already registered.`,
    };
  }

  // Engine and chassis numbers are unique platform-wide; a clear message here
  // beats a database constraint error.
  const clash = await db.vehicle.findFirst({
    where: {
      OR: [
        { engineNumber: v.engineNumber },
        { chassisNumber: v.chassisNumber },
      ],
    },
    select: { registrationNumber: true },
  });
  if (clash) {
    return {
      success: false,
      error: `A vehicle with these particulars is already registered (${clash.registrationNumber}).`,
    };
  }

  const nowSubmitted = submitted + 1;
  const complete = nowSubmitted >= request.vehicleCount;

  await db.$transaction(async (tx) => {
    await tx.vehicleSubmission.create({
      data: {
        submissionRequestId,
        registrationNumber: v.registrationNumber,
        vehicleType: v.vehicleType,
        make: v.make,
        model: v.model,
        engineNumber: v.engineNumber,
        chassisNumber: v.chassisNumber,
        routesServed: v.routesServed || null,
        roadworthinessExpiry: v.roadworthinessExpiry
          ? new Date(v.roadworthinessExpiry)
          : null,
      },
    });

    await tx.vehicle.create({
      data: {
        companyId: request.companyId,
        registrationNumber: v.registrationNumber,
        vehicleType: v.vehicleType,
        make: v.make,
        model: v.model,
        engineNumber: v.engineNumber,
        chassisNumber: v.chassisNumber,
        routesServed: v.routesServed || null,
        roadworthinessExpiry: v.roadworthinessExpiry
          ? new Date(v.roadworthinessExpiry)
          : null,
        addedByUserId: session.userId,
      },
    });

    const actualTotal = await tx.vehicle.count({
      where: { companyId: request.companyId, removedAt: null },
    });

    await tx.massTransitCompany.update({
      where: { id: request.companyId },
      data: { currentFleetSize: actualTotal },
    });

    // Only closes once every declared vehicle is in.
    if (complete) {
      await tx.vehicleSubmissionRequest.update({
        where: { id: submissionRequestId },
        data: { status: "SUBMITTED", submittedAt: new Date() },
      });
    }

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "VEHICLE_SUBMITTED",
        entityType: "MASS_TRANSIT",
        entityId: request.companyId,
        changeDescription: `Vehicle ${v.registrationNumber} submitted (${nowSubmitted} of ${request.vehicleCount})${complete ? " — declaration complete" : ""}`,
      },
    });
  });

  revalidatePath("/fleet-operators");
  revalidatePath("/fleet-operators/submit-vehicles");
  revalidatePath(`/fleet-operators/${request.companyId}`);

  return {
    success: true,
    data: {
      submitted: nowSubmitted,
      declared: request.vehicleCount,
      remaining: request.vehicleCount - nowSubmitted,
    },
  };
}

/** Removes a vehicle submitted in error, while the request is still open. */
export async function removeSubmittedVehicle(
  submissionId: string,
): Promise<ActionResult<void>> {
  const session = await requireRole(["EXTERNAL_APPLICANT", "ENUMERATOR"]);

  const submission = await db.vehicleSubmission.findUnique({
    where: { id: submissionId },
    select: {
      id: true,
      registrationNumber: true,
      submissionRequest: {
        select: {
          id: true,
          status: true,
          companyId: true,
          company: { select: { contactUserId: true } },
        },
      },
    },
  });

  if (!submission) return { success: false, error: "Vehicle not found." };

  const req = submission.submissionRequest;
  const isOwner = req.company.contactUserId === session.userId;
  if (!isOwner && session.role !== "ENUMERATOR") {
    return { success: false, error: "Unauthorized." };
  }
  if (req.status !== "PENDING") {
    return {
      success: false,
      error: "This declaration is closed and can no longer be edited.",
    };
  }

  await db.$transaction(async (tx) => {
    await tx.vehicleSubmission.delete({ where: { id: submissionId } });
    await tx.vehicle.deleteMany({
      where: {
        companyId: req.companyId,
        registrationNumber: submission.registrationNumber,
      },
    });
    await tx.massTransitCompany.update({
      where: { id: req.companyId },
      data: { currentFleetSize: { decrement: 1 } },
    });
  });

  revalidatePath("/fleet-operators/submit-vehicles");
  return { success: true };
}

export async function submitVehicleDetails(
  prevState: ActionResult<void> | undefined,
  formData: FormData,
): Promise<ActionResult<void>> {
  const session = await requireRole(["EXTERNAL_APPLICANT"]);

  const submissionRequestId = formData.get("submissionRequestId") as string;
  const vehiclesJson = formData.get("vehicles") as string;

  // Verify the request belongs to this user's company
  const request = await db.vehicleSubmissionRequest.findUnique({
    where: { id: submissionRequestId },
    select: {
      id: true,
      companyId: true,
      vehicleCount: true,
      status: true,
      company: { select: { contactUserId: true } },
    },
  });

  if (!request) {
    return { success: false, error: "Vehicle submission request not found." };
  }

  if (request.company.contactUserId !== session.userId) {
    return { success: false, error: "Unauthorized." };
  }

  if (request.status !== "PENDING") {
    return {
      success: false,
      error: "This request is no longer pending.",
    };
  }

  // Parse and validate vehicles
  let vehicles: unknown[];
  try {
    vehicles = JSON.parse(vehiclesJson);
    if (!Array.isArray(vehicles) || vehicles.length !== request.vehicleCount) {
      return {
        success: false,
        error: `Please submit exactly ${request.vehicleCount} vehicles.`,
      };
    }
  } catch {
    return { success: false, error: "Invalid vehicle data." };
  }

  const parsedVehicles: z.infer<typeof vehicleDetailSchema>[] = [];
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicleDetailSchema.safeParse(vehicles[i]);
    if (!v.success) {
      return {
        success: false,
        error: `Vehicle ${i + 1}: ${v.error.issues[0].message}`,
      };
    }
    parsedVehicles.push(v.data);
  }

  // Verify intra-batch uniqueness and platform-wide plate collision
  const seenBatchPlates = new Set<string>();
  for (let i = 0; i < parsedVehicles.length; i++) {
    const reg = parsedVehicles[i].registrationNumber.trim().toUpperCase();
    const compact = reg.replace(/[^A-Z0-9]/g, "");
    if (seenBatchPlates.has(compact)) {
      return {
        success: false,
        error: `Duplicate plate number '${reg}' found within your submission batch (Vehicle ${i + 1}).`,
      };
    }
    seenBatchPlates.add(compact);

    const plateCheck = await checkDuplicatePlateNumber(reg);
    if (plateCheck.isTaken) {
      return {
        success: false,
        error: `Vehicle ${i + 1}: ${plateCheck.message || `Plate number '${reg}' is already registered.`}`,
      };
    }
  }

  // Create vehicle submissions and create Vehicle records
  await db.$transaction(async (tx) => {
    for (const v of parsedVehicles) {
      // Create VehicleSubmission record
      await tx.vehicleSubmission.create({
        data: {
          submissionRequestId,
          registrationNumber: v.registrationNumber,
          vehicleType: v.vehicleType,
          make: v.make,
          model: v.model,
          engineNumber: v.engineNumber,
          chassisNumber: v.chassisNumber,
          routesServed: v.routesServed || null,
          roadworthinessExpiry: v.roadworthinessExpiry
            ? new Date(v.roadworthinessExpiry)
            : null,
        },
      });

      // Also create actual Vehicle record linked to company
      await tx.vehicle.create({
        data: {
          companyId: request.companyId,
          registrationNumber: v.registrationNumber,
          vehicleType: v.vehicleType,
          make: v.make,
          model: v.model,
          engineNumber: v.engineNumber,
          chassisNumber: v.chassisNumber,
          routesServed: v.routesServed || null,
          roadworthinessExpiry: v.roadworthinessExpiry
            ? new Date(v.roadworthinessExpiry)
            : null,
          addedByUserId: session.userId,
        },
      });
    }

    // Mark request as submitted
    await tx.vehicleSubmissionRequest.update({
      where: { id: submissionRequestId },
      data: {
        status: "SUBMITTED",
        submittedAt: new Date(),
      },
    });

    // Audit log
    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "VEHICLE_DETAILS_SUBMITTED",
        entityType: "MASS_TRANSIT",
        entityId: submissionRequestId,
        changeDescription: `${parsedVehicles.length} vehicle details submitted for request ${submissionRequestId}`,
      },
    });
  });

  revalidatePath("/fleet-operators");
  return { success: true };
}

/**
 * Staff/Commissioner requests an applicant to submit vehicle details.
 * Called after application approval, to request the detailed vehicle information.
 */
export async function requestVehicleSubmission(
  companyId: string,
  vehicleCount: number,
): Promise<ActionResult<void>> {
  const session = await requireAuth();

  // Verify requester has permission
  const canRequest = canIssuePermits(session.role);
  if (!canRequest) {
    return { success: false, error: "Unauthorized." };
  }

  // Check if company exists
  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    select: { id: true },
  });

  if (!company) {
    return { success: false, error: "Company not found." };
  }

  // Check if a request already exists for this company
  const existingRequest = await db.vehicleSubmissionRequest.findFirst({
    where: { companyId },
    select: { id: true },
  });

  // Create or update vehicle submission request
  if (existingRequest) {
    await db.vehicleSubmissionRequest.update({
      where: { id: existingRequest.id },
      data: {
        vehicleCount,
        status: "PENDING",
        requestedByUser: session.userId,
      },
    });
  } else {
    await db.vehicleSubmissionRequest.create({
      data: {
        companyId,
        vehicleCount,
        status: "PENDING",
        requestedByUser: session.userId,
      },
    });
  }

  revalidatePath(`/fleet-operators/${companyId}`);
  return { success: true };
}

// ==================== ADMIN EDIT MASS TRANSIT ====================

/**
 * Update a mass transit company application's details:
 * - Company name, CAC, ASIN, brand colour, fleet sizes, documents
 * - Contact particulars (person, phone, email)
 * - Primary terminal location and manager details
 * - Declared facilities checklist
 * - Workflow status overrides, permit details, and assessed fee/levy
 * Available to Admins, HODs, and Executives.
 */
export async function updateMassTransitCompany(
  companyId: string,
  formData: FormData,
): Promise<ActionResult> {
  const session = await requireRole([
    "ADMIN",
    "SYSTEM_ADMIN",
    "HOD_PARKS",
    "HOD_TRANSPORT_OPS",
    "HOD_PARKS_REVALIDATION",
    "COMMISSIONER",
    "PERMANENT_SECRETARY",
  ]);

  const company = await db.massTransitCompany.findUnique({
    where: { id: companyId },
    include: {
      terminals: {
        orderBy: { terminalNumber: "asc" },
        take: 1,
      },
    },
  });
  if (!company)
    return { success: false, error: "Mass transit company not found" };

  const companyName = formData.get("companyName") as string;
  const cacNumber = formData.get("cacNumber") as string;
  const asinNumber = formData.get("asinNumber") as string;
  const contactPerson = formData.get("contactPerson") as string;
  const contactPhone = formData.get("contactPhone") as string;
  const contactEmail = formData.get("contactEmail") as string;
  const businessPremisesCert = formData.get("businessPremisesCert") as string;
  const ansaaRegistration = formData.get("ansaaRegistration") as string;
  const approvedColour = formData.get("approvedColour") as string;

  // Documents can be attached at edit time by the officer completing the
  // record - CAC certificate, land ownership and corporate ASIN. Optional,
  // and existing values are kept when a field is left blank.
  const cacDocumentId = formData.get("cacDocumentId") as string | null;
  const landOwnershipDocId = formData.get("landOwnershipDocId") as
    | string
    | null;
  const corporateAsinDocumentId = formData.get("corporateAsinDocumentId") as
    | string
    | null;

  const currentFleetSizeRaw = formData.get("currentFleetSize") as string;
  const currentFleetSize = currentFleetSizeRaw
    ? parseInt(currentFleetSizeRaw, 10)
    : company.currentFleetSize;

  const minFleetSizeRaw = formData.get("minFleetSize") as string;
  const minFleetSize = minFleetSizeRaw
    ? parseInt(minFleetSizeRaw, 10)
    : company.minFleetSize;

  // Workflow / Permit / Fee overrides
  const applicationStatus = formData.get("applicationStatus") as string;
  const permitStatus = formData.get("permitStatus") as string;
  const permitNumber = formData.get("permitNumber") as string;
  const psRecommendationNotes = formData.get("psRecommendationNotes") as string;

  const monthlyLevyNairaRaw = formData.get("monthlyLevyAmount") as string;
  const assessedFeeNairaRaw = formData.get("assessedFeeAmount") as string;

  const monthlyLevyAmount = monthlyLevyNairaRaw
    ? Math.round(parseFloat(monthlyLevyNairaRaw) * 100)
    : company.monthlyLevyAmount;

  const assessedFeeAmount = assessedFeeNairaRaw
    ? Math.round(parseFloat(assessedFeeNairaRaw) * 100)
    : company.assessedFeeAmount;

  // Facilities JSON
  const facilitiesJsonRaw = formData.get("facilitiesAvailable") as string;
  let facilitiesAvailable = company.facilitiesAvailable;
  if (facilitiesJsonRaw) {
    try {
      facilitiesAvailable = JSON.parse(facilitiesJsonRaw);
    } catch {
      // Keep existing if unparseable
    }
  }

  // Terminal fields
  const terminalId = formData.get("terminalId") as string;
  const terminalLocationAddress = formData.get(
    "terminalLocationAddress",
  ) as string;
  const terminalGpsCoordinates = formData.get(
    "terminalGpsCoordinates",
  ) as string;
  const terminalManagerName = formData.get("terminalManagerName") as string;
  const terminalManagerPhone = formData.get("terminalManagerPhone") as string;
  const terminalManagerEmail = formData.get("terminalManagerEmail") as string;
  const terminalManagerResidentialAddress = formData.get(
    "terminalManagerResidentialAddress",
  ) as string;
  const terminalBusinessPremisesCertNo = formData.get(
    "terminalBusinessPremisesCertNo",
  ) as string;

  if (!companyName?.trim()) {
    return { success: false, error: "Company name is required." };
  }

  // Check unique constraints if cacNumber is changed
  if (cacNumber?.trim() && cacNumber.trim() !== company.cacNumber) {
    const existing = await db.massTransitCompany.findUnique({
      where: { cacNumber: cacNumber.trim() },
    });
    if (existing && existing.id !== companyId) {
      return {
        success: false,
        error: "CAC Number is already used by another company.",
      };
    }
  }

  // Check unique constraints if asinNumber is changed
  if (asinNumber?.trim() && asinNumber.trim() !== company.asinNumber) {
    const existing = await db.massTransitCompany.findUnique({
      where: { asinNumber: asinNumber.trim() },
    });
    if (existing && existing.id !== companyId) {
      return {
        success: false,
        error: "ASIN Number is already used by another company.",
      };
    }
  }

  // Check unique constraints if permitNumber is changed
  if (permitNumber?.trim() && permitNumber.trim() !== company.permitNumber) {
    const existingPermit = await db.massTransitCompany.findUnique({
      where: { permitNumber: permitNumber.trim() },
    });
    if (existingPermit && existingPermit.id !== companyId) {
      return {
        success: false,
        error: "Permit number is already assigned to another company.",
      };
    }
  }

  await db.$transaction(async (tx) => {
    const res = await tx.massTransitCompany.update({
      where: { id: companyId },
      data: {
        companyName: companyName.trim(),
        address: (formData.get("address") as string | null)?.trim() || null,
        cacNumber: cacNumber?.trim() || null,
        asinNumber: asinNumber?.trim() || null,
        contactPerson: contactPerson?.trim() || null,
        contactPhone: contactPhone?.trim() || null,
        contactEmail: contactEmail?.trim() || null,
        businessPremisesCert: businessPremisesCert?.trim() || null,
        ansaaRegistration: ansaaRegistration?.trim() || null,
        approvedColour: approvedColour?.trim() || null,
        // Only overwrite when a new document was actually uploaded, so the
        // Save button does not blank one that was already attached.
        ...(cacDocumentId ? { cacDocumentId } : {}),
        ...(landOwnershipDocId ? { landOwnershipDocId } : {}),
        ...(corporateAsinDocumentId ? { corporateAsinDocumentId } : {}),
        currentFleetSize:
          typeof currentFleetSize === "number" && !isNaN(currentFleetSize)
            ? currentFleetSize
            : (company.currentFleetSize ?? 0),
        minFleetSize:
          typeof minFleetSize === "number" && !isNaN(minFleetSize)
            ? minFleetSize
            : (company.minFleetSize ?? 5),
        applicationStatus:
          (applicationStatus?.trim() as any) || company.applicationStatus,
        permitStatus: (permitStatus?.trim() as any) || company.permitStatus,
        permitNumber: permitNumber?.trim() || company.permitNumber,
        psRecommendationNotes:
          psRecommendationNotes?.trim() || company.psRecommendationNotes,
        monthlyLevyAmount:
          typeof monthlyLevyAmount === "number" && !isNaN(monthlyLevyAmount)
            ? monthlyLevyAmount
            : null,
        assessedFeeAmount:
          typeof assessedFeeAmount === "number" && !isNaN(assessedFeeAmount)
            ? assessedFeeAmount
            : null,
        facilitiesAvailable: facilitiesAvailable ?? undefined,
      },
    });

    // Update primary terminal if address or manager details were provided
    if (
      terminalLocationAddress?.trim() ||
      terminalManagerName?.trim() ||
      terminalManagerPhone?.trim()
    ) {
      const primaryTerm =
        (terminalId &&
          (await tx.terminal.findUnique({ where: { id: terminalId } }))) ||
        company.terminals[0];

      if (primaryTerm) {
        await tx.terminal.update({
          where: { id: primaryTerm.id },
          data: {
            locationAddress:
              terminalLocationAddress?.trim() || primaryTerm.locationAddress,
            gpsCoordinates:
              terminalGpsCoordinates?.trim() || primaryTerm.gpsCoordinates,
            managerName: terminalManagerName?.trim() || primaryTerm.managerName,
            managerPhone:
              terminalManagerPhone?.trim() || primaryTerm.managerPhone,
            managerEmail:
              terminalManagerEmail?.trim() || primaryTerm.managerEmail,
            managerResidentialAddress:
              terminalManagerResidentialAddress?.trim() ||
              primaryTerm.managerResidentialAddress,
            businessPremisesCertNo:
              terminalBusinessPremisesCertNo?.trim() ||
              primaryTerm.businessPremisesCertNo,
            facilitiesAvailable: facilitiesAvailable ?? undefined,
          },
        });
      } else if (
        terminalLocationAddress?.trim() &&
        terminalManagerName?.trim() &&
        terminalManagerPhone?.trim()
      ) {
        await tx.terminal.create({
          data: {
            companyId,
            locationAddress: terminalLocationAddress.trim(),
            gpsCoordinates: terminalGpsCoordinates?.trim() || null,
            managerName: terminalManagerName.trim(),
            managerPhone: terminalManagerPhone.trim(),
            managerEmail: terminalManagerEmail?.trim() || "",
            managerResidentialAddress:
              terminalManagerResidentialAddress?.trim() || "",
            businessPremisesCertNo:
              terminalBusinessPremisesCertNo?.trim() || null,
            facilitiesAvailable: facilitiesAvailable ?? undefined,
            terminalNumber: 1,
            applicationStatus: "SUBMITTED",
          },
        });
      }
    }

    await tx.auditLog.create({
      data: {
        performedByUserId: session.userId,
        action: "MASS_TRANSIT_UPDATED_BY_ADMIN",
        entityType: "MASS_TRANSIT",
        entityId: companyId,
        oldValues: JSON.stringify({
          companyName: company.companyName,
          cacNumber: company.cacNumber,
          asinNumber: company.asinNumber,
          contactPerson: company.contactPerson,
          contactPhone: company.contactPhone,
          applicationStatus: company.applicationStatus,
          permitNumber: company.permitNumber,
        }),
        newValues: JSON.stringify({
          companyName: res.companyName,
          cacNumber: res.cacNumber,
          asinNumber: res.asinNumber,
          contactPerson: res.contactPerson,
          contactPhone: res.contactPhone,
          applicationStatus: res.applicationStatus,
          permitNumber: res.permitNumber,
        }),
        changeDescription: `Mass transit application details and terminal updated by ${session.role}.`,
      },
    });
  });

  revalidatePath(`/fleet-operators/${companyId}`);
  revalidatePath(`/fleet-operators/${companyId}/approval-letter`);
  revalidatePath(`/fleet-operators/${companyId}/edit`);
  revalidatePath("/fleet-operators");
  revalidatePath("/letter-approvals");

  return { success: true };
}
