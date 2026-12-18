import type { Prisma } from "@prisma/client";

/**
 * The Fleet Operators (mass transit) list filter, shared by the list and its
 * Excel export so "Approved, search Peace" returns the same companies in both.
 *
 * Staff-wide: it does not scope to an applicant or an Enumerator. Callers add
 * their own ownership scope on top.
 */
export function massTransitFilter(f: {
  status?: string;
  /** Companies with a later-added terminal at this status. */
  terminalStatus?: string;
  search?: string;
}): Prisma.MassTransitCompanyWhereInput {
  const where: Prisma.MassTransitCompanyWhereInput = {};

  if (f.status && f.status !== "ALL") {
    where.applicationStatus = f.status as Prisma.EnumApplicationStatusFilter["equals"];
  }

  if (f.terminalStatus) {
    where.terminals = {
      some: {
        addedAt: { not: null },
        motorParkId: null,
        applicationStatus: f.terminalStatus as Prisma.EnumApplicationStatusFilter["equals"],
      },
    };
  }

  if (f.search) {
    where.OR = [
      { companyName: { contains: f.search, mode: "insensitive" } },
      { cacNumber: { contains: f.search, mode: "insensitive" } },
    ];
  }

  return where;
}
