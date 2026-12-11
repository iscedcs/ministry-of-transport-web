"use server";

import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { authorize } from "@/lib/auth";
import { checkStoredUrl } from "@/lib/media-url";
import { buildStaffSecurityCode, staffCodePrefix } from "@/lib/staff-code";
import { canAccessParkStaff } from "@/lib/park-access";

const NOT_YOUR_PARK = "You can only manage staff at your own motor park.";

export async function onboardParkStaff(data: {
  motorParkId: string;
  name: string;
  role: string;
  photoUrl: string;
}) {
  try {
    // This action previously had no authorization whatsoever — any signed-in
    // user could add staff to any park.
    const authz = await authorize([
      "COMMISSIONER",
      "PERMANENT_SECRETARY",
      "ENUMERATOR",
      "HOD_PARKS",
      "HOD_TRANSPORT_OPS",
      "HOD_PARKS_REVALIDATION",
      "SYSTEM_ADMIN",
      "ADMIN",
      "EXTERNAL_APPLICANT",
    ]);
    if (!authz.ok) return { success: false, error: authz.error };
    if (!(await canAccessParkStaff(authz.session, data.motorParkId))) {
      return { success: false, error: NOT_YOUR_PARK };
    }

    const photoProblem = checkStoredUrl(data.photoUrl, "Staff photograph");
    if (photoProblem) return { success: false, error: photoProblem };

    const park = await db.motorPark.findUnique({
      where: { id: data.motorParkId },
      select: {
        id: true,
        businessName: true,
        townCity: true,
        applicationStatus: true,
        permitStatus: true,
        approvedAt: true,
      },
    });

    const isApproved =
      park &&
      (park.applicationStatus === "APPROVED" ||
        park.applicationStatus === "TEMPORAL_APPROVAL" ||
        park.permitStatus === "ACTIVE" ||
        !!park.approvedAt);

    if (!park || !isApproved) {
      return {
        success: false,
        error:
          "Only approved or temporally approved motor parks can onboard staff.",
      };
    }

    const prefix = staffCodePrefix(park.businessName, park.townCity);
    let staff;
    for (let attempt = 1; !staff; attempt++) {
      // The next number must be new to this park, and also unused by any
      // other park whose codes start the same way.
      const [own, samePrefix] = await Promise.all([
        db.parkStaff.aggregate({
          where: { motorParkId: park.id },
          _max: { parkSerialNumber: true },
        }),
        db.parkStaff.findMany({
          where: { securityCode: { startsWith: prefix } },
          select: { securityCode: true },
        }),
      ]);
      const nextSerial =
        Math.max(
          own._max.parkSerialNumber ?? 0,
          ...samePrefix.map((s) => Number(s.securityCode.slice(prefix.length)) || 0),
        ) + 1;

      try {
        staff = await db.parkStaff.create({
          data: {
            motorParkId: park.id,
            parkSerialNumber: nextSerial,
            // MOT/Awk/Isc./001 — the format printed on the reflective vest, so
            // the code an officer reads aloud matches the one worn.
            securityCode: buildStaffSecurityCode(
              park.businessName,
              park.townCity,
              nextSerial,
            ),
            name: data.name,
            role: data.role,
            photoUrl: data.photoUrl,
            profileUrl: "", // Will update after getting ID
          },
        });
      } catch (error) {
        // Someone else took the number between reading and saving.
        const taken =
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
        if (!taken || attempt >= 5) throw error;
      }
    }

    // Update with actual profile URL
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL!;
    const profileUrl = `${baseUrl}/verify/park-staff/${staff.id}`;

    // Simple QR generation using an external service for now (or standard lib)
    const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(profileUrl)}`;

    await db.parkStaff.update({
      where: { id: staff.id },
      data: { profileUrl, qrCodeUrl },
    });

    revalidatePath(`/motor-parks/${park.id}/staff`);
    return { success: true, data: staff.id };
  } catch (error: any) {
    console.error("Staff Onboarding Error:", error);
    return { success: false, error: "Failed to onboard staff" };
  }
}

export async function deleteParkStaff(staffId: string, parkId: string) {
  try {
    const authz = await authorize([
      "COMMISSIONER",
      "PERMANENT_SECRETARY",
      "ENUMERATOR",
      "HOD_PARKS",
      "HOD_TRANSPORT_OPS",
      "HOD_PARKS_REVALIDATION",
      "SYSTEM_ADMIN",
      "ADMIN",
      "EXTERNAL_APPLICANT",
    ]);
    if (!authz.ok) return { success: false, error: authz.error };

    // Checked against the park the staff member is really at, not the one the
    // caller names.
    const staff = await db.parkStaff.findUnique({
      where: { id: staffId },
      select: { motorParkId: true },
    });
    if (!staff) return { success: false, error: "Staff member not found" };
    if (!(await canAccessParkStaff(authz.session, staff.motorParkId))) {
      return { success: false, error: NOT_YOUR_PARK };
    }

    await db.parkStaff.delete({
      where: { id: staffId },
    });
    revalidatePath(`/motor-parks/${parkId}/staff`);
    return { success: true };
  } catch (error) {
    console.error("Delete Staff Error:", error);
    return { success: false, error: "Failed to delete staff member" };
  }
}
