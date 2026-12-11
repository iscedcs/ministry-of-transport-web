/**
 * Makes deactivated motor parks and mass transit companies invisible.
 *
 * Applied to the shared database client, so every list, total, search and
 * public lookup skips them without each query having to remember to, and any
 * attempt to change one fails. The same goes for the terminals and vehicles of
 * a deactivated company.
 *
 * `findUnique` is deliberately left alone: the record's own page needs to load
 * it to say that it is deactivated, and duplicate checks need the truth.
 *
 * To include deactivated records, mention `deactivatedAt` in the `where`:
 * `{ ...INCLUDING_DEACTIVATED }` for all of them, or
 * `deactivatedAt: { not: null }` for only those. Number sequences (permit
 * numbers, Park IDs) MUST include them, or a number gets issued twice.
 */
import { Prisma } from "@prisma/client";

export const INCLUDING_DEACTIVATED = { deactivatedAt: undefined };

const SCOPED = new Set([
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
  "update",
  "updateMany",
  "delete",
  "deleteMany",
]);

type Where = Record<string, unknown>;

interface Operation {
  operation: string;
  args: unknown;
  query: (args: never) => Promise<unknown>;
}

/** For MotorPark and MassTransitCompany. */
function ownRecord({ operation, args, query }: Operation) {
  const current = (args ?? {}) as { where?: Where };
  if (!SCOPED.has(operation) || (current.where && "deactivatedAt" in current.where)) {
    return query(args as never);
  }
  return query({ ...current, where: { ...current.where, deactivatedAt: null } } as never);
}

/** For Terminal and Vehicle, which belong to a company. */
function companyRecord({ operation, args, query }: Operation) {
  if (!SCOPED.has(operation)) return query(args as never);
  const current = (args ?? {}) as { where?: Where };
  const and = current.where?.AND ? [current.where.AND].flat() : [];
  return query({
    ...current,
    where: { ...current.where, AND: [...and, { company: { deactivatedAt: null } }] },
  } as never);
}

export const hideDeactivated = Prisma.defineExtension({
  name: "hide-deactivated",
  query: {
    motorPark: { $allOperations: ownRecord },
    massTransitCompany: { $allOperations: ownRecord },
    terminal: { $allOperations: companyRecord },
    vehicle: { $allOperations: companyRecord },
  },
});
