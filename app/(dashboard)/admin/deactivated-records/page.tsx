/**
 * Deactivated motor parks and mass transit companies. They are hidden from the
 * normal lists, so this is where to find one to reactivate it.
 */
import Link from "next/link";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { fmtDateTimeShort } from "@/lib/utils/format";
import { DEACTIVATION_ROLES } from "@/lib/deactivation-roles";

export const metadata = {
  title: "Deactivated Records — Ministry of Transport",
};

export default async function DeactivatedRecordsPage() {
  await requireRole(DEACTIVATION_ROLES);

  const where = { deactivatedAt: { not: null } };
  const [parks, companies] = await Promise.all([
    db.motorPark.findMany({
      where,
      select: { id: true, businessName: true, deactivatedAt: true, deactivationReason: true },
    }),
    db.massTransitCompany.findMany({
      where,
      select: { id: true, companyName: true, deactivatedAt: true, deactivationReason: true },
    }),
  ]);

  const rows = [
    ...parks.map((p) => ({
      ...p,
      name: p.businessName,
      type: "Motor park",
      href: `/motor-parks/${p.id}`,
    })),
    ...companies.map((c) => ({
      ...c,
      name: c.companyName,
      type: "Mass transit",
      href: `/fleet-operators/${c.id}`,
    })),
  ].sort((a, b) => b.deactivatedAt!.getTime() - a.deactivatedAt!.getTime());

  return (
    <div className="flex flex-col gap-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Deactivated Records</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Motor parks and mass transit companies taken out of use. Open one to see
          why, or to reactivate it.
        </p>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-2xl border border-border/60 bg-card p-8 text-center text-sm text-muted-foreground">
          Nothing has been deactivated.
        </p>
      ) : (
        <ul className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card">
          {rows.map((r) => (
            <li key={r.href}>
              <Link href={r.href} className="block p-4 hover:bg-muted/30">
                <div className="flex items-start justify-between gap-4">
                  <p className="text-sm font-semibold text-foreground">{r.name}</p>
                  <span className="text-xs text-muted-foreground whitespace-nowrap">
                    {fmtDateTimeShort(r.deactivatedAt!)}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {r.type} · {r.deactivationReason}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
