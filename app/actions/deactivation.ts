"use server";

/**
 * Deactivate (and reactivate) a motor park or mass transit company that was
 * created in error, e.g. an operator who applied for the wrong service.
 *
 * Nothing is deleted. The record is hidden (lib/deactivation-filter.ts), its
 * unpaid fees and pending inspections are cancelled, and the numbers that must
 * be unique are released so a new application can use them. Released values get
 * a suffix, and the originals are kept in `deactivationSnapshot` so the record
 * can be put back exactly as it was.
 */

import { revalidatePath } from "next/cache";
import { Prisma, type InspectionStatus, type PermitStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { authorize } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { checkDuplicatePlateNumber } from "@/lib/plate-validation";
import { DEACTIVATION_ROLES, type DeactivationKind } from "@/lib/deactivation-roles";

type Tx = Prisma.TransactionClient;
type Result = { success: true } | { success: false; error: string };

interface Cancelled {
  paymentIds: string[];
  inspections: { id: string; status: InspectionStatus; psRejectionReason: string | null }[];
}

interface ParkSnapshot extends Cancelled {
  anssidNumber: string;
  feeIds: string[];
  /** Set when the park went down with the mass transit company it belongs to. */
  withCompanyId?: string;
}

interface CompanySnapshot extends Cancelled {
  asinNumber: string | null;
  cacNumber: string | null;
  parkIds: string[];
  vehicles: {
    id: string;
    registrationNumber: string;
    engineNumber: string;
    chassisNumber: string;
    status: PermitStatus;
    removedAt: string | null;
  }[];
  drivers: { id: string; licenseNumber: string }[];
  submissions: { id: string; registrationNumber: string; engineNumber: string; chassisNumber: string }[];
}

const TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 };

/** Frees a unique value while keeping it readable. */
const release = (value: string, recordId: string) => `${value}~off-${recordId.slice(-8)}`;

/** An expected refusal, shown to the user as written. */
class Refused extends Error {}

async function cancelPending(
  tx: Tx,
  paymentWhere: Prisma.PaymentWhereInput,
  inspectionWhere: Prisma.InspectionWhereInput,
): Promise<Cancelled> {
  const payments = await tx.payment.findMany({
    where: { ...paymentWhere, status: "PENDING" },
    select: { id: true },
  });
  const inspections = await tx.inspection.findMany({
    where: {
      ...inspectionWhere,
      status: { in: ["PENDING_PS_APPROVAL", "SCHEDULED", "IN_PROGRESS"] },
    },
    select: { id: true, status: true, psRejectionReason: true },
  });
  const paymentIds = payments.map((p) => p.id);

  await tx.payment.updateMany({
    where: { id: { in: paymentIds } },
    data: { status: "CANCELLED" },
  });
  await tx.inspection.updateMany({
    where: { id: { in: inspections.map((i) => i.id) } },
    data: { status: "REJECTED", psRejectionReason: "Cancelled: the record was deactivated." },
  });

  return { paymentIds, inspections };
}

async function restoreCancelled(tx: Tx, snapshot: Cancelled) {
  // Only what is still cancelled: a payment that went through since stays paid.
  await tx.payment.updateMany({
    where: { id: { in: snapshot.paymentIds }, status: "CANCELLED" },
    data: { status: "PENDING" },
  });
  for (const i of snapshot.inspections) {
    await tx.inspection.update({
      where: { id: i.id },
      data: { status: i.status, psRejectionReason: i.psRejectionReason },
    });
  }
}

async function deactivatePark(
  tx: Tx,
  parkId: string,
  by: { userId: string; reason: string },
  withCompanyId?: string,
) {
  const park = await tx.motorPark.findUnique({
    where: { id: parkId },
    select: { anssidNumber: true, deactivatedAt: true },
  });
  if (!park) throw new Refused("Motor park not found.");
  if (park.deactivatedAt) throw new Refused("This motor park is already deactivated.");

  const fees = await tx.motorParkFee.findMany({
    where: { motorParkId: parkId, status: "PENDING" },
    select: { id: true },
  });
  const feeIds = fees.map((f) => f.id);
  await tx.motorParkFee.updateMany({
    where: { id: { in: feeIds } },
    data: { status: "CANCELLED" },
  });

  const cancelled = await cancelPending(
    tx,
    { motorParkId: parkId },
    { OR: [{ motorParkId: parkId }, { linkedEntityId: parkId }] },
  );

  const snapshot: ParkSnapshot = {
    anssidNumber: park.anssidNumber,
    feeIds,
    withCompanyId,
    ...cancelled,
  };

  await tx.motorPark.update({
    where: { id: parkId, deactivatedAt: null },
    data: {
      anssidNumber: release(park.anssidNumber, parkId),
      deactivatedAt: new Date(),
      deactivatedByUserId: by.userId,
      deactivationReason: by.reason,
      deactivationSnapshot: snapshot as unknown as Prisma.InputJsonValue,
    },
  });
}

async function deactivateCompany(tx: Tx, companyId: string, by: { userId: string; reason: string }) {
  const company = await tx.massTransitCompany.findUnique({
    where: { id: companyId },
    select: {
      asinNumber: true,
      cacNumber: true,
      deactivatedAt: true,
      terminals: { select: { id: true, motorParkId: true } },
    },
  });
  if (!company) throw new Refused("Company not found.");
  if (company.deactivatedAt) throw new Refused("This company is already deactivated.");

  // Children first: once the company is marked, they can no longer be changed.
  const parkIds: string[] = [];
  for (const { motorParkId } of company.terminals) {
    if (!motorParkId) continue;
    const live = await tx.motorPark.findFirst({ where: { id: motorParkId }, select: { id: true } });
    if (!live) continue;
    await deactivatePark(tx, motorParkId, by, companyId);
    parkIds.push(motorParkId);
  }

  const vehicles = await tx.vehicle.findMany({
    where: { companyId },
    select: {
      id: true,
      registrationNumber: true,
      engineNumber: true,
      chassisNumber: true,
      status: true,
      removedAt: true,
    },
  });
  for (const v of vehicles) {
    await tx.vehicle.update({
      where: { id: v.id },
      data: {
        registrationNumber: release(v.registrationNumber, v.id),
        engineNumber: release(v.engineNumber, v.id),
        chassisNumber: release(v.chassisNumber, v.id),
        status: "SUSPENDED",
        removedAt: v.removedAt ?? new Date(),
      },
    });
  }

  const drivers = await tx.driver.findMany({
    where: { companyId },
    select: { id: true, licenseNumber: true },
  });
  for (const d of drivers) {
    await tx.driver.update({
      where: { id: d.id },
      data: { licenseNumber: release(d.licenseNumber, d.id) },
    });
  }

  const submissions = await tx.vehicleSubmission.findMany({
    where: { submissionRequest: { companyId } },
    select: { id: true, registrationNumber: true, engineNumber: true, chassisNumber: true },
  });
  for (const s of submissions) {
    await tx.vehicleSubmission.update({
      where: { id: s.id },
      data: {
        registrationNumber: release(s.registrationNumber, s.id),
        engineNumber: release(s.engineNumber, s.id),
        chassisNumber: release(s.chassisNumber, s.id),
      },
    });
  }

  const cancelled = await cancelPending(
    tx,
    { massTransitCompanyId: companyId },
    { linkedEntityId: { in: [companyId, ...company.terminals.map((t) => t.id)] } },
  );

  const snapshot: CompanySnapshot = {
    asinNumber: company.asinNumber,
    cacNumber: company.cacNumber,
    parkIds,
    vehicles: vehicles.map((v) => ({ ...v, removedAt: v.removedAt?.toISOString() ?? null })),
    drivers,
    submissions,
    ...cancelled,
  };

  await tx.massTransitCompany.update({
    where: { id: companyId, deactivatedAt: null },
    data: {
      asinNumber: company.asinNumber && release(company.asinNumber, companyId),
      cacNumber: company.cacNumber && release(company.cacNumber, companyId),
      deactivatedAt: new Date(),
      deactivatedByUserId: by.userId,
      deactivationReason: by.reason,
      deactivationSnapshot: snapshot as unknown as Prisma.InputJsonValue,
    },
  });
}

const CLEARED = {
  deactivatedAt: null,
  deactivatedByUserId: null,
  deactivationReason: null,
  deactivationSnapshot: Prisma.DbNull,
};

async function reactivatePark(tx: Tx, parkId: string) {
  const park = await tx.motorPark.findUnique({
    where: { id: parkId },
    select: { deactivatedAt: true, deactivationSnapshot: true },
  });
  if (!park?.deactivatedAt) throw new Refused("This motor park is not deactivated.");
  const snapshot = park.deactivationSnapshot as unknown as ParkSnapshot;

  const taken = await tx.motorPark.findUnique({
    where: { anssidNumber: snapshot.anssidNumber },
    select: { id: true },
  });
  if (taken) {
    throw new Refused(
      `Cannot reactivate: another motor park now uses ASIN ${snapshot.anssidNumber}.`,
    );
  }

  await tx.motorPark.update({
    where: { id: parkId, deactivatedAt: { not: null } },
    data: { ...CLEARED, anssidNumber: snapshot.anssidNumber },
  });
  await tx.motorParkFee.updateMany({
    where: { id: { in: snapshot.feeIds }, status: "CANCELLED" },
    data: { status: "PENDING" },
  });
  await restoreCancelled(tx, snapshot);
}

async function reactivateCompany(tx: Tx, companyId: string) {
  const company = await tx.massTransitCompany.findUnique({
    where: { id: companyId },
    select: { deactivatedAt: true, deactivationSnapshot: true },
  });
  if (!company?.deactivatedAt) throw new Refused("This company is not deactivated.");
  const snapshot = company.deactivationSnapshot as unknown as CompanySnapshot;

  // Everything released must still be free before anything is put back.
  if (
    snapshot.asinNumber &&
    (await tx.massTransitCompany.findUnique({
      where: { asinNumber: snapshot.asinNumber },
      select: { id: true },
    }))
  ) {
    throw new Refused(`Cannot reactivate: another company now uses ASIN ${snapshot.asinNumber}.`);
  }
  if (
    snapshot.cacNumber &&
    (await tx.massTransitCompany.findUnique({
      where: { cacNumber: snapshot.cacNumber },
      select: { id: true },
    }))
  ) {
    throw new Refused(`Cannot reactivate: another company now uses CAC ${snapshot.cacNumber}.`);
  }
  for (const v of snapshot.vehicles) {
    const taken = await tx.vehicle.findUnique({
      where: { registrationNumber: v.registrationNumber },
      select: { id: true },
    });
    if (taken || (await checkDuplicatePlateNumber(v.registrationNumber)).isTaken) {
      throw new Refused(
        `Cannot reactivate: plate ${v.registrationNumber} has since been registered again.`,
      );
    }
  }
  for (const d of snapshot.drivers) {
    if (await tx.driver.findUnique({ where: { licenseNumber: d.licenseNumber }, select: { id: true } })) {
      throw new Refused(
        `Cannot reactivate: driver licence ${d.licenseNumber} has since been registered again.`,
      );
    }
  }

  // Company first: its children cannot be changed while it is deactivated.
  await tx.massTransitCompany.update({
    where: { id: companyId, deactivatedAt: { not: null } },
    data: {
      ...CLEARED,
      asinNumber: snapshot.asinNumber,
      cacNumber: snapshot.cacNumber,
    },
  });
  for (const v of snapshot.vehicles) {
    await tx.vehicle.update({
      where: { id: v.id },
      data: {
        registrationNumber: v.registrationNumber,
        engineNumber: v.engineNumber,
        chassisNumber: v.chassisNumber,
        status: v.status,
        removedAt: v.removedAt ? new Date(v.removedAt) : null,
      },
    });
  }
  for (const d of snapshot.drivers) {
    await tx.driver.update({ where: { id: d.id }, data: { licenseNumber: d.licenseNumber } });
  }
  for (const s of snapshot.submissions) {
    const { id, ...values } = s;
    await tx.vehicleSubmission.update({ where: { id }, data: values });
  }
  for (const parkId of snapshot.parkIds) {
    await reactivatePark(tx, parkId);
  }
  await restoreCancelled(tx, snapshot);
}

function refresh(kind: DeactivationKind, id: string) {
  const base = kind === "park" ? "/motor-parks" : "/fleet-operators";
  revalidatePath(base);
  revalidatePath(`${base}/${id}`);
  revalidatePath("/admin/deactivated-records");
}

const ENTITY = { park: "MOTOR_PARK", company: "MASS_TRANSIT" } as const;

function failure(action: string, err: unknown): Result {
  if (err instanceof Refused) return { success: false, error: err.message };
  console.error(`${action} failed:`, err);
  // A unique clash here means something released was taken in the meantime.
  return { success: false, error: `Could not ${action}. Nothing was changed.` };
}

export async function deactivateRecord(
  kind: DeactivationKind,
  id: string,
  reason: string,
): Promise<Result> {
  const authz = await authorize(DEACTIVATION_ROLES);
  if (!authz.ok) return { success: false, error: authz.error };
  if (kind !== "park" && kind !== "company") return { success: false, error: "Unknown record." };

  const why = typeof reason === "string" ? reason.trim() : "";
  if (why.length < 10) {
    return { success: false, error: "Give a reason of at least 10 characters." };
  }

  try {
    const by = { userId: authz.session.userId, reason: why };
    await db.$transaction(
      (tx) => (kind === "park" ? deactivatePark(tx, id, by) : deactivateCompany(tx, id, by)),
      TX_OPTIONS,
    );
  } catch (err) {
    return failure("deactivate", err);
  }

  await recordAudit({
    action: `${ENTITY[kind]}_DEACTIVATED`,
    entityType: ENTITY[kind],
    entityId: id,
    changeDescription: `Deactivated. Reason: ${why}`,
  });
  refresh(kind, id);
  return { success: true };
}

export async function reactivateRecord(kind: DeactivationKind, id: string): Promise<Result> {
  const authz = await authorize(DEACTIVATION_ROLES);
  if (!authz.ok) return { success: false, error: authz.error };
  if (kind !== "park" && kind !== "company") return { success: false, error: "Unknown record." };

  try {
    if (kind === "park") {
      const park = await db.motorPark.findUnique({
        where: { id },
        select: { deactivationSnapshot: true },
      });
      const parent = (park?.deactivationSnapshot as unknown as ParkSnapshot | null)?.withCompanyId;
      if (parent) {
        return {
          success: false,
          error: "This park was deactivated with its mass transit company. Reactivate the company instead.",
        };
      }
    }
    await db.$transaction(
      (tx) => (kind === "park" ? reactivatePark(tx, id) : reactivateCompany(tx, id)),
      TX_OPTIONS,
    );
  } catch (err) {
    return failure("reactivate", err);
  }

  await recordAudit({
    action: `${ENTITY[kind]}_REACTIVATED`,
    entityType: ENTITY[kind],
    entityId: id,
    changeDescription: "Reactivated",
  });
  refresh(kind, id);
  return { success: true };
}
