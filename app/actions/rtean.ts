"use server";

/**
 * RTEAN (Road Transport Employers Association of Nigeria) — Server Actions
 *
 * Its own register of vehicles and drivers, run the same way as commercial
 * vehicle registration (app/actions/cvr.ts).
 *
 * Stage 1: createRteanRegistration — vehicle + owner + driver + operational info
 * Stage 2: assignRteanVin — generates and writes the VIN (designated roles only)
 *
 * All mutating actions call authorize() with the effective role set before
 * touching the database. Role sets are resolved from SystemConfiguration at
 * runtime so no deployment is needed when an admin changes access.
 */

import { db } from "@/lib/db";
import { authorize } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { logStickerEvents, stickerChange } from "@/lib/sticker-ledger";
import { revalidatePath } from "next/cache";
import { getRteanWriteRoles, getRteanViewRoles, getRteanVinRoles } from "@/lib/rtean-roles";
import {
  checkDuplicatePlateNumber,
  normalizePlateDisplay,
} from "@/lib/plate-validation";
import type {
  CvrVehicleCategory,
  CvrOperationType,
  CvrRegistrationStatus,
} from "@prisma/client";

// ─── Input types ────────────────────────────────────────────────────────────

export interface RteanVehicleInput {
  // Vehicle Information
  plateNumber: string;
  chassisNumber: string;
  category: CvrVehicleCategory;
  make?: string;
  model?: string;
  year?: string;
  vehicleType?: string;
  asinNumber?: string;
  tCode?: string;
  color?: string;
  vehicleStatus?: string;
  stickerNumber?: string;
  // RTEAN membership (both optional)
  membershipNumber?: string;
  branch?: string;
  // Owner Information (all optional per spec)
  ownerName?: string;
  ownerPhone?: string;
  ownerAddress?: string;
  ownerGender?: string;
  ownerMaritalStatus?: string;
  ownerWhatsApp?: string;
  // Operational Information
  operationType?: CvrOperationType;
  townId?: string;
  lgaId?: string;
  fromTownId?: string;
  toTownId?: string;
}

export interface RteanDriverInput {
  fullName: string;
  residentialAddress: string;
  phoneNumber: string;
  gender: string;
  state?: string;
  city?: string;
  nokFullName?: string;
  nokPhoneNumber?: string;
  nokRelationship?: string;
  passportPhotoUrl?: string;
}

export interface CreateRteanRegistrationInput {
  vehicle: RteanVehicleInput;
  driver?: RteanDriverInput;
}

// ─── VIN generation ──────────────────────────────────────────────────────────

const CATEGORY_LETTER: Record<CvrVehicleCategory, string> = {
  BUS: "B",
  SHUTTLE_BUS: "B",
  MINIBUS: "B",
  TRUCK: "T",
  TRICYCLE: "K",
  OTHER: "X",
};

/**
 * Generates the next VIN for the given LGA, Town and category.
 * Format: RTEAN/<LGA abbreviation>/<Town>/<serial 3-padded><categoryLetter>
 * e.g. RTEAN/AWS/Awka/001B
 *
 * The LGA is abbreviated — "Idemili North" on a printed VIN is too long to
 * read off a vehicle at a glance, and some LGAs run longer still. Town is
 * still spelled out; abbreviating LGAs only was the specific ask.
 *
 * Serial is scoped to (LGA, Town, category letter) so each combination
 * restarts at 001. The next number is derived from existing VINs to keep
 * things consistent even after manual corrections.
 */
async function generateVin(
  lgaAbbr: string,
  townName: string,
  category: CvrVehicleCategory,
): Promise<string> {
  const letter = CATEGORY_LETTER[category];
  const prefix = `RTEAN/${lgaAbbr}/${townName}/`;
  // Find the highest serial already in use for this prefix + letter
  const existing = await db.rteanVehicle.findMany({
    where: {
      vin: { startsWith: prefix },
    },
    select: { vin: true },
  });

  let maxSerial = 0;
  const suffixPattern = new RegExp(`^${prefix.replace(/[/]/g, "\\/")}(\\d+)${letter}$`);
  for (const { vin } of existing) {
    if (!vin) continue;
    const m = vin.match(suffixPattern);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxSerial) maxSerial = n;
    }
  }

  const serial = String(maxSerial + 1).padStart(3, "0");
  return `${prefix}${serial}${letter}`;
}

// ─── Actions ─────────────────────────────────────────────────────────────────

/**
 * Stage 1: Register a RTEAN vehicle.
 * Creates RteanVehicle (and optionally RteanDriver) and links them.
 * Sets vehicle status to REGISTERED on success.
 */
export async function createRteanRegistration(input: CreateRteanRegistrationInput): Promise<
  { success: true; vehicleId: string } | { success: false; error: string }
> {
  const writeRoles = await getRteanWriteRoles();
  const authz = await authorize(writeRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  const { vehicle: v, driver: d } = input;

  try {
    // Check for duplicate plate across entire platform (RTEAN, CVR, TRACAS, ...)
    const plateCheck = await checkDuplicatePlateNumber(v.plateNumber);
    if (plateCheck.isTaken) {
      return {
        success: false,
        error: plateCheck.message || `Plate number ${v.plateNumber} is already registered.`,
      };
    }

    // Check for duplicate chassis in RTEAN
    const existingChassis = await db.rteanVehicle.findUnique({
      where: { chassisNumber: v.chassisNumber },
      select: { id: true },
    });
    if (existingChassis) return { success: false, error: `Chassis number ${v.chassisNumber} is already registered.` };

    // Create driver first if provided
    let driverId: string | undefined;
    if (d) {
      const newDriver = await db.rteanDriver.create({
        data: {
          fullName: d.fullName,
          residentialAddress: d.residentialAddress,
          phoneNumber: d.phoneNumber,
          gender: d.gender,
          state: d.state,
          city: d.city,
          nokFullName: d.nokFullName,
          nokPhoneNumber: d.nokPhoneNumber,
          nokRelationship: d.nokRelationship,
          passportPhotoUrl: d.passportPhotoUrl,
          capturedByUserId: authz.session.userId,
        },
      });
      driverId = newDriver.id;

      await recordAudit({
        action: "RTEAN_DRIVER_ONBOARDED",
        entityType: "RteanDriver",
        entityId: newDriver.id,
        changeDescription: `Driver "${d.fullName}" registered for RTEAN`,
      });
    }

    // Create the vehicle
    const vehicle = await db.rteanVehicle.create({
      data: {
        plateNumber: v.plateNumber,
        chassisNumber: v.chassisNumber,
        category: v.category,
        make: v.make,
        model: v.model,
        year: v.year,
        vehicleType: v.vehicleType,
        asinNumber: v.asinNumber,
        tCode: v.tCode,
        color: v.color,
        vehicleStatus: v.vehicleStatus,
        stickerNumber: v.stickerNumber,
        membershipNumber: v.membershipNumber?.trim() || null,
        branch: v.branch?.trim() || null,
        ownerName: v.ownerName,
        ownerPhone: v.ownerPhone,
        ownerAddress: v.ownerAddress,
        ownerGender: v.ownerGender,
        ownerMaritalStatus: v.ownerMaritalStatus,
        ownerWhatsApp: v.ownerWhatsApp,
        operationType: v.operationType,
        townId: v.townId,
        lgaId: v.lgaId,
        fromTownId: v.fromTownId,
        toTownId: v.toTownId,
        assignedDriverId: driverId,
        capturedByUserId: authz.session.userId,
        status: "REGISTERED",
      },
    });

    await logStickerEvents(
      stickerChange("RTEAN", vehicle.id, null, v.stickerNumber, authz.session.userId),
    );

    await recordAudit({
      action: "RTEAN_VEHICLE_ONBOARDED",
      entityType: "RteanVehicle",
      entityId: vehicle.id,
      changeDescription: `Vehicle ${v.plateNumber} (${v.category}) registered`,
    });

    revalidatePath("/rtean");
    revalidatePath("/enumerator");
    return { success: true, vehicleId: vehicle.id };
  } catch (err: unknown) {
    console.error("createRteanRegistration error:", err);
    return { success: false, error: "Failed to register vehicle. Please try again." };
  }
}

/**
 * Pre-flight validation action for client forms (register/edit) to test if a plate
 * number already exists anywhere in the database (RTEAN, CVR, TRACAS, ...).
 */
export async function checkRteanPlateAvailability(
  plate: string,
  excludeVehicleId?: string,
): Promise<{ available: boolean; message?: string }> {
  if (!plate?.trim()) return { available: true };
  const check = await checkDuplicatePlateNumber(plate, { rteanVehicleId: excludeVehicleId });
  if (check.isTaken) {
    return { available: false, message: check.message };
  }
  return { available: true };
}

/**
 * Stage 2: Assign a Vehicle Identification Number to a registered vehicle.
 * Same roles as for commercial vehicles: cvr.vin.roles (+ SYSTEM_ADMIN).
 */
export async function assignRteanVin(vehicleId: string): Promise<
  { success: true; vin: string } | { success: false; error: string }
> {
  const vinRoles = await getRteanVinRoles();
  const authz = await authorize(vinRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  try {
    const vehicle = await db.rteanVehicle.findUnique({
      where: { id: vehicleId },
      include: { lga: true, town: true },
    });

    if (!vehicle) return { success: false, error: "Vehicle not found." };
    if (vehicle.status === "IDENTIFIED") return { success: false, error: "This vehicle already has a VIN assigned." };
    if (!vehicle.lgaId || !vehicle.townId) {
      return { success: false, error: "Vehicle must have an LGA and Town set before a VIN can be assigned." };
    }
    if (!vehicle.lga || !vehicle.town) {
      return { success: false, error: "LGA or Town record could not be found." };
    }

    const vin = await generateVin(
      vehicle.lga.abbreviation || vehicle.lga.name,
      vehicle.town.name,
      vehicle.category,
    );

    await db.rteanVehicle.update({
      where: { id: vehicleId },
      data: {
        vin,
        vinAssignedAt: new Date(),
        vinAssignedByUserId: authz.session.userId,
        status: "IDENTIFIED",
      },
    });

    await recordAudit({
      action: "RTEAN_VIN_ASSIGNED",
      entityType: "RteanVehicle",
      entityId: vehicleId,
      changeDescription: `VIN ${vin} assigned to vehicle ${vehicle.plateNumber}`,
    });

    revalidatePath("/rtean");
    revalidatePath(`/rtean/${vehicleId}`);
    return { success: true, vin };
  } catch (err: unknown) {
    console.error("assignRteanVin error:", err);
    return { success: false, error: "Failed to assign VIN. Please try again." };
  }
}

/**
 * Create a standalone driver record (without linking to a vehicle immediately).
 */
export async function createRteanDriver(input: RteanDriverInput): Promise<
  { success: true; driverId: string } | { success: false; error: string }
> {
  const writeRoles = await getRteanWriteRoles();
  const authz = await authorize(writeRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  try {
    const driver = await db.rteanDriver.create({
      data: {
        fullName: input.fullName,
        residentialAddress: input.residentialAddress,
        phoneNumber: input.phoneNumber,
        gender: input.gender,
        state: input.state,
        city: input.city,
        nokFullName: input.nokFullName,
        nokPhoneNumber: input.nokPhoneNumber,
        nokRelationship: input.nokRelationship,
        passportPhotoUrl: input.passportPhotoUrl,
        capturedByUserId: authz.session.userId,
      },
    });

    await recordAudit({
      action: "RTEAN_DRIVER_ONBOARDED",
      entityType: "RteanDriver",
      entityId: driver.id,
      changeDescription: `Driver "${input.fullName}" created`,
    });

    revalidatePath("/rtean");
    return { success: true, driverId: driver.id };
  } catch (err: unknown) {
    console.error("createRteanDriver error:", err);
    return { success: false, error: "Failed to create driver." };
  }
}

/** Assign a driver to a vehicle. */
export async function assignRteanDriver(
  vehicleId: string,
  driverId: string,
): Promise<{ success: boolean; error?: string }> {
  const writeRoles = await getRteanWriteRoles();
  const authz = await authorize(writeRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  try {
    await db.rteanVehicle.update({
      where: { id: vehicleId },
      data: { assignedDriverId: driverId },
    });
    await recordAudit({
      action: "RTEAN_DRIVER_ASSIGNED",
      entityType: "RteanVehicle",
      entityId: vehicleId,
      changeDescription: `Driver ${driverId} assigned`,
    });
    revalidatePath(`/rtean/${vehicleId}`);
    return { success: true };
  } catch (err: unknown) {
    console.error("assignRteanDriver error:", err);
    return { success: false, error: "Failed to assign driver." };
  }
}

/** Remove driver assignment from a vehicle. */
export async function unassignRteanDriver(vehicleId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  const writeRoles = await getRteanWriteRoles();
  const authz = await authorize(writeRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  try {
    await db.rteanVehicle.update({
      where: { id: vehicleId },
      data: { assignedDriverId: null },
    });
    await recordAudit({
      action: "RTEAN_DRIVER_UNASSIGNED",
      entityType: "RteanVehicle",
      entityId: vehicleId,
      changeDescription: "Driver unassigned",
    });
    revalidatePath(`/rtean/${vehicleId}`);
    return { success: true };
  } catch (err: unknown) {
    console.error("unassignRteanDriver error:", err);
    return { success: false, error: "Failed to unassign driver." };
  }
}

/** Swap a vehicle's driver for another. */
export async function reassignRteanDriver(
  vehicleId: string,
  newDriverId: string,
): Promise<{ success: boolean; error?: string }> {
  return assignRteanDriver(vehicleId, newDriverId);
}

/** Update vehicle/owner/operational fields, and optionally driver fields. */
export async function updateRteanVehicle(
  vehicleId: string,
  input: Partial<RteanVehicleInput> & {
    driver?: Partial<RteanDriverInput>;
  },
): Promise<{ success: boolean; error?: string }> {
  const writeRoles = await getRteanWriteRoles();
  const authz = await authorize(writeRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  try {
    const current = await db.rteanVehicle.findUnique({
      where: { id: vehicleId },
      select: { assignedDriverId: true },
    });

    // If plate number is being updated, verify it doesn't clash with any vehicle across all modules
    if (input.plateNumber !== undefined && input.plateNumber.trim()) {
      const plateCheck = await checkDuplicatePlateNumber(input.plateNumber, {
        rteanVehicleId: vehicleId,
      });
      if (plateCheck.isTaken) {
        return {
          success: false,
          error: plateCheck.message || `Plate number ${input.plateNumber} is already registered.`,
        };
      }
    }

    // If chassis number is being updated, verify uniqueness in RTEAN
    if (input.chassisNumber !== undefined && input.chassisNumber.trim()) {
      const chassisUpper = input.chassisNumber.trim().toUpperCase();
      const existingChassis = await db.rteanVehicle.findFirst({
        where: { chassisNumber: chassisUpper, id: { not: vehicleId } },
        select: { id: true },
      });
      if (existingChassis) {
        return {
          success: false,
          error: `Chassis number ${input.chassisNumber} is already registered.`,
        };
      }
    }

    // If driver details are provided, update existing driver or create new driver
    let newAssignedDriverId: string | undefined = undefined;
    if (input.driver) {
      if (current?.assignedDriverId) {
        await db.rteanDriver.update({
          where: { id: current.assignedDriverId },
          data: {
            ...(input.driver.fullName !== undefined && { fullName: input.driver.fullName }),
            ...(input.driver.residentialAddress !== undefined && { residentialAddress: input.driver.residentialAddress }),
            ...(input.driver.phoneNumber !== undefined && { phoneNumber: input.driver.phoneNumber }),
            ...(input.driver.gender !== undefined && { gender: input.driver.gender }),
            ...(input.driver.state !== undefined && { state: input.driver.state }),
            ...(input.driver.city !== undefined && { city: input.driver.city }),
            ...(input.driver.nokFullName !== undefined && { nokFullName: input.driver.nokFullName }),
            ...(input.driver.nokPhoneNumber !== undefined && { nokPhoneNumber: input.driver.nokPhoneNumber }),
            ...(input.driver.nokRelationship !== undefined && { nokRelationship: input.driver.nokRelationship }),
            ...(input.driver.passportPhotoUrl !== undefined && { passportPhotoUrl: input.driver.passportPhotoUrl }),
          },
        });
      } else if (input.driver.fullName?.trim()) {
        const createdDriver = await db.rteanDriver.create({
          data: {
            fullName: input.driver.fullName.trim(),
            residentialAddress: input.driver.residentialAddress || "Not specified",
            phoneNumber: input.driver.phoneNumber || "Not specified",
            gender: input.driver.gender || "Male",
            state: input.driver.state,
            city: input.driver.city,
            nokFullName: input.driver.nokFullName,
            nokPhoneNumber: input.driver.nokPhoneNumber,
            nokRelationship: input.driver.nokRelationship,
            passportPhotoUrl: input.driver.passportPhotoUrl,
            capturedByUserId: authz.session.userId,
          },
        });
        newAssignedDriverId = createdDriver.id;
      }
    }

    const stickerBefore =
      input.stickerNumber !== undefined
        ? (
            await db.rteanVehicle.findUnique({
              where: { id: vehicleId },
              select: { stickerNumber: true },
            })
          )?.stickerNumber ?? null
        : null;

    await db.rteanVehicle.update({
      where: { id: vehicleId },
      data: {
        ...(input.plateNumber !== undefined && { plateNumber: normalizePlateDisplay(input.plateNumber) }),
        ...(input.chassisNumber !== undefined && { chassisNumber: input.chassisNumber }),
        ...(input.category !== undefined && { category: input.category }),
        ...(input.make !== undefined && { make: input.make }),
        ...(input.model !== undefined && { model: input.model }),
        ...(input.year !== undefined && { year: input.year }),
        ...(input.vehicleType !== undefined && { vehicleType: input.vehicleType }),
        ...(input.asinNumber !== undefined && { asinNumber: input.asinNumber }),
        ...(input.tCode !== undefined && { tCode: input.tCode }),
        ...(input.color !== undefined && { color: input.color }),
        ...(input.vehicleStatus !== undefined && { vehicleStatus: input.vehicleStatus }),
        ...(input.stickerNumber !== undefined && { stickerNumber: input.stickerNumber }),
        ...(input.membershipNumber !== undefined && { membershipNumber: input.membershipNumber.trim() || null }),
        ...(input.branch !== undefined && { branch: input.branch.trim() || null }),
        ...(input.ownerName !== undefined && { ownerName: input.ownerName }),
        ...(input.ownerPhone !== undefined && { ownerPhone: input.ownerPhone }),
        ...(input.ownerAddress !== undefined && { ownerAddress: input.ownerAddress }),
        ...(input.ownerGender !== undefined && { ownerGender: input.ownerGender }),
        ...(input.ownerMaritalStatus !== undefined && { ownerMaritalStatus: input.ownerMaritalStatus }),
        ...(input.ownerWhatsApp !== undefined && { ownerWhatsApp: input.ownerWhatsApp }),
        ...(input.operationType !== undefined && { operationType: input.operationType }),
        ...(input.townId !== undefined && { townId: input.townId }),
        ...(input.lgaId !== undefined && { lgaId: input.lgaId }),
        ...(input.fromTownId !== undefined && { fromTownId: input.fromTownId }),
        ...(input.toTownId !== undefined && { toTownId: input.toTownId }),
        ...(newAssignedDriverId && { assignedDriverId: newAssignedDriverId }),
      },
    });

    if (input.stickerNumber !== undefined) {
      await logStickerEvents(
        stickerChange(
          "RTEAN",
          vehicleId,
          stickerBefore,
          input.stickerNumber,
          authz.session.userId,
        ),
      );
    }

    await recordAudit({
      action: "RTEAN_VEHICLE_UPDATED",
      entityType: "RteanVehicle",
      entityId: vehicleId,
      changeDescription: "Vehicle and associated records updated",
    });

    revalidatePath(`/rtean/${vehicleId}`);
    revalidatePath("/rtean");
    return { success: true };
  } catch (err: unknown) {
    console.error("updateRteanVehicle error:", err);
    return { success: false, error: "Failed to update vehicle record." };
  }
}

/** Standalone update for a driver record. */
export async function updateRteanDriver(
  driverId: string,
  input: Partial<RteanDriverInput>,
): Promise<{ success: boolean; error?: string }> {
  const writeRoles = await getRteanWriteRoles();
  const authz = await authorize(writeRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  try {
    await db.rteanDriver.update({
      where: { id: driverId },
      data: {
        ...(input.fullName !== undefined && { fullName: input.fullName }),
        ...(input.residentialAddress !== undefined && { residentialAddress: input.residentialAddress }),
        ...(input.phoneNumber !== undefined && { phoneNumber: input.phoneNumber }),
        ...(input.gender !== undefined && { gender: input.gender }),
        ...(input.state !== undefined && { state: input.state }),
        ...(input.city !== undefined && { city: input.city }),
        ...(input.nokFullName !== undefined && { nokFullName: input.nokFullName }),
        ...(input.nokPhoneNumber !== undefined && { nokPhoneNumber: input.nokPhoneNumber }),
        ...(input.nokRelationship !== undefined && { nokRelationship: input.nokRelationship }),
        ...(input.passportPhotoUrl !== undefined && { passportPhotoUrl: input.passportPhotoUrl }),
      },
    });

    await recordAudit({
      action: "RTEAN_DRIVER_UPDATED",
      entityType: "RteanDriver",
      entityId: driverId,
      changeDescription: "Driver record updated",
    });

    revalidatePath("/rtean");
    return { success: true };
  } catch (err: unknown) {
    console.error("updateRteanDriver error:", err);
    return { success: false, error: "Failed to update driver." };
  }
}

// ─── Read actions ─────────────────────────────────────────────────────────────

const RTEAN_PAGE_SIZE = 25;

export interface RteanVehicleRow {
  id: string;
  plateNumber: string;
  chassisNumber: string;
  category: CvrVehicleCategory;
  make: string | null;
  model: string | null;
  color: string | null;
  status: CvrRegistrationStatus;
  vin: string | null;
  stickerNumber: string | null;
  membershipNumber: string | null;
  branch: string | null;
  operationType: CvrOperationType | null;
  lgaName: string | null;
  townName: string | null;
  driverName: string | null;
  capturedByUserId: string;
  createdAt: Date;
}

export interface RteanDriverRow {
  id: string;
  fullName: string;
  phoneNumber: string;
  gender: string;
  state: string | null;
  city: string | null;
  passportPhotoUrl: string | null;
  vehicleCount: number;
  capturedByUserId: string;
  createdAt: Date;
}

export async function getRteanVehicles(opts: {
  page?: number;
  search?: string;
  status?: CvrRegistrationStatus;
}): Promise<
  | {
      success: true;
      vehicles: RteanVehicleRow[];
      stats: { total: number; identified: number; pendingVin: number };
      pagination: { page: number; pageSize: number; total: number; totalPages: number };
    }
  | { success: false; error: string }
> {
  const viewRoles = await getRteanViewRoles();
  const authz = await authorize(viewRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  const page = Math.max(1, opts.page ?? 1);
  const search = opts.search?.trim() ?? "";

  try {
    const where = {
      ...(opts.status ? { status: opts.status } : {}),
      ...(search
        ? {
            OR: [
              { plateNumber: { contains: search, mode: "insensitive" as const } },
              { chassisNumber: { contains: search, mode: "insensitive" as const } },
              { ownerName: { contains: search, mode: "insensitive" as const } },
              { stickerNumber: { contains: search, mode: "insensitive" as const } },
              { vin: { contains: search, mode: "insensitive" as const } },
              { membershipNumber: { contains: search, mode: "insensitive" as const } },
              { branch: { contains: search, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };

    const [rows, total, identified, pendingVin] = await Promise.all([
      db.rteanVehicle.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * RTEAN_PAGE_SIZE,
        take: RTEAN_PAGE_SIZE,
        include: {
          lga: { select: { name: true } },
          town: { select: { name: true } },
          driver: { select: { fullName: true } },
        },
      }),
      db.rteanVehicle.count({ where }),
      db.rteanVehicle.count({ where: { status: "IDENTIFIED" } }),
      db.rteanVehicle.count({ where: { status: "REGISTERED" } }),
    ]);

    const vehicles: RteanVehicleRow[] = rows.map((v) => ({
      id: v.id,
      plateNumber: v.plateNumber,
      chassisNumber: v.chassisNumber,
      category: v.category,
      make: v.make,
      model: v.model,
      color: v.color,
      status: v.status,
      vin: v.vin,
      stickerNumber: v.stickerNumber,
      membershipNumber: v.membershipNumber,
      branch: v.branch,
      operationType: v.operationType,
      lgaName: v.lga?.name ?? null,
      townName: v.town?.name ?? null,
      driverName: v.driver?.fullName ?? null,
      capturedByUserId: v.capturedByUserId,
      createdAt: v.createdAt,
    }));

    return {
      success: true,
      vehicles,
      stats: { total: await db.rteanVehicle.count(), identified, pendingVin },
      pagination: {
        page,
        pageSize: RTEAN_PAGE_SIZE,
        total,
        totalPages: Math.max(1, Math.ceil(total / RTEAN_PAGE_SIZE)),
      },
    };
  } catch (err: unknown) {
    console.error("getRteanVehicles error:", err);
    return { success: false, error: "Failed to load vehicles." };
  }
}

export async function getRteanVehicle(vehicleId: string): Promise<
  | {
      success: true;
      vehicle: Awaited<ReturnType<typeof db.rteanVehicle.findUnique>> & object;
    }
  | { success: false; error: string }
> {
  const viewRoles = await getRteanViewRoles();
  const authz = await authorize(viewRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  try {
    const vehicle = await db.rteanVehicle.findUnique({
      where: { id: vehicleId },
      include: {
        driver: true,
        lga: true,
        town: true,
      },
    });
    if (!vehicle) return { success: false, error: "Vehicle not found." };
    return { success: true, vehicle };
  } catch (err: unknown) {
    console.error("getRteanVehicle error:", err);
    return { success: false, error: "Failed to load vehicle." };
  }
}

export async function getRteanDrivers(opts: {
  page?: number;
  search?: string;
}): Promise<
  | {
      success: true;
      drivers: RteanDriverRow[];
      pagination: { page: number; pageSize: number; total: number; totalPages: number };
    }
  | { success: false; error: string }
> {
  const viewRoles = await getRteanViewRoles();
  const authz = await authorize(viewRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  const page = Math.max(1, opts.page ?? 1);
  const search = opts.search?.trim() ?? "";

  try {
    const where = search
      ? {
          OR: [
            { fullName: { contains: search, mode: "insensitive" as const } },
            { phoneNumber: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : {};

    const [rows, total] = await Promise.all([
      db.rteanDriver.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * RTEAN_PAGE_SIZE,
        take: RTEAN_PAGE_SIZE,
        include: { _count: { select: { vehicles: true } } },
      }),
      db.rteanDriver.count({ where }),
    ]);

    const drivers: RteanDriverRow[] = rows.map((d) => ({
      id: d.id,
      fullName: d.fullName,
      phoneNumber: d.phoneNumber,
      gender: d.gender,
      state: d.state,
      city: d.city,
      passportPhotoUrl: d.passportPhotoUrl,
      vehicleCount: d._count.vehicles,
      capturedByUserId: d.capturedByUserId,
      createdAt: d.createdAt,
    }));

    return {
      success: true,
      drivers,
      pagination: {
        page,
        pageSize: RTEAN_PAGE_SIZE,
        total,
        totalPages: Math.max(1, Math.ceil(total / RTEAN_PAGE_SIZE)),
      },
    };
  } catch (err: unknown) {
    console.error("getRteanDrivers error:", err);
    return { success: false, error: "Failed to load drivers." };
  }
}

export async function getRteanLgasAndTowns(): Promise<
  | {
      success: true;
      lgas: { id: string; name: string; state: string; towns: { id: string; name: string }[] }[];
    }
  | { success: false; error: string }
> {
  // This is a read-only reference data endpoint — allow any authenticated user.
  const viewRoles = await getRteanViewRoles();
  const authz = await authorize(viewRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  try {
    const lgas = await db.cvrLga.findMany({
      orderBy: { name: "asc" },
      include: {
        towns: { orderBy: { name: "asc" }, select: { id: true, name: true } },
      },
    });
    return {
      success: true,
      lgas: lgas.map((l) => ({
        id: l.id,
        name: l.name,
        state: l.state,
        towns: l.towns,
      })),
    };
  } catch (err: unknown) {
    console.error("getRteanLgasAndTowns error:", err);
    return { success: false, error: "Failed to load LGAs and towns." };
  }
}

/** Available (unassigned) RTEAN drivers — for the assign-driver picker. */
export async function getAvailableRteanDrivers(search?: string): Promise<
  { success: true; drivers: { id: string; fullName: string; phoneNumber: string; passportPhotoUrl: string | null }[] }
  | { success: false; error: string }
> {
  const writeRoles = await getRteanWriteRoles();
  const authz = await authorize(writeRoles);
  if (!authz.ok) return { success: false, error: authz.error };

  try {
    const where = search?.trim()
      ? {
          OR: [
            { fullName: { contains: search.trim(), mode: "insensitive" as const } },
            { phoneNumber: { contains: search.trim(), mode: "insensitive" as const } },
          ],
        }
      : {};

    const drivers = await db.rteanDriver.findMany({
      where,
      orderBy: { fullName: "asc" },
      take: 50,
      select: { id: true, fullName: true, phoneNumber: true, passportPhotoUrl: true },
    });

    return { success: true, drivers };
  } catch (err: unknown) {
    console.error("getAvailableRteanDrivers error:", err);
    return { success: false, error: "Failed to load drivers." };
  }
}
