import { requireRole } from "@/lib/auth";
import { AIRS_PAGE_ROLES } from "@/lib/airs-roles";
import {
  getApprovedParkRegister,
  getVehicleCounts,
  summarise,
} from "@/lib/airs-register";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState, StatCard } from "@/components/ui/misc";
import { ExportExcelButton } from "@/components/export-excel-button";
import { fmtDateShort, formatNaira } from "@/lib/utils/format";
import Link from "next/link";

export const metadata = {
  title: "Approved Motor Parks — Ministry of Transport",
};

const PER_PAGE = 25;

interface PageProps {
  searchParams: Promise<{ q?: string; lga?: string; page?: string }>;
}

/**
 * The one page an AIRS officer has: the approved motor parks, who runs them,
 * where they are and what they pay, with a download for the whole list.
 * The two administrators can open it too, to see exactly what AIRS sees.
 */
export default async function AirsPage({ searchParams }: PageProps) {
  await requireRole(AIRS_PAGE_ROLES);

  const sp = await searchParams;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const lga = (sp.lga ?? "").trim().slice(0, 100);
  const page = Math.max(1, Number(sp.page ?? 1) || 1);

  const [register, vehicles] = await Promise.all([
    getApprovedParkRegister({ q, lga }),
    getVehicleCounts(),
  ]);

  const totals = summarise(register.all);
  const vehicleTotal = vehicles.reduce((n, v) => n + v.count, 0);

  const totalPages = Math.max(1, Math.ceil(register.rows.length / PER_PAGE));
  const current = Math.min(page, totalPages);
  const rows = register.rows.slice((current - 1) * PER_PAGE, current * PER_PAGE);
  const filtered = Boolean(q || lga);

  const paging: Record<string, string> = {};
  if (q) paging.q = q;
  if (lga) paging.lga = lga;

  return (
    <div className="flex max-w-7xl flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1
            className="text-2xl font-bold text-foreground"
            style={{ fontFamily: "var(--font-display)" }}>
            Approved Motor Parks
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Every motor park approved by the Ministry of Transport: who runs it,
            where it is and what it pays. Download the list as an Excel file to
            print or send on.
          </p>
        </div>
        <ExportExcelButton href="/airs/export" params={{ q, lga }} />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label="Approved parks"
          value={totals.approvedParks.toLocaleString("en-NG")}
          delta={`in ${totals.lgaCount} LGA${totals.lgaCount === 1 ? "" : "s"}`}
        />
        <StatCard
          label="Temporary approvals"
          value={totals.temporaryParks.toLocaleString("en-NG")}
          delta="included above"
        />
        <StatCard
          label="Monthly fees"
          value={formatNaira(totals.monthlyFeesKobo)}
          delta={
            totals.parksWithoutFee > 0
              ? `${totals.parksWithoutFee} park${totals.parksWithoutFee === 1 ? "" : "s"} with no fee set`
              : "across all approved parks"
          }
        />
        <StatCard
          label="Vehicles onboarded"
          value={vehicleTotal.toLocaleString("en-NG")}
          delta="across all registers"
        />
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Vehicles onboarded, by register
        </h2>
        <ul className="flex flex-wrap gap-2">
          {vehicles.map((v) => (
            <li
              key={v.label}
              className="rounded-lg border border-border px-2.5 py-1 text-xs text-foreground">
              {v.label}{" "}
              <span className="font-semibold text-muted-foreground">
                {v.count.toLocaleString("en-NG")}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          Counts only. A vehicle on more than one register is counted under each.
        </p>
      </section>

      <section className="flex flex-col gap-4">
        <form method="GET" action="/airs" className="flex flex-wrap gap-2">
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="Search park, owner, ASIN, phone, town…"
            aria-label="Search approved motor parks"
            className="h-10 w-full max-w-md rounded-lg border border-border bg-background px-3 text-sm"
          />
          <select
            name="lga"
            defaultValue={lga}
            aria-label="Filter by LGA"
            className="h-10 rounded-lg border border-border bg-background px-3 text-sm">
            <option value="">All LGAs</option>
            {register.lgas.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
          <Button type="submit" variant="outline">
            Search
          </Button>
          {filtered && (
            <Button asChild variant="ghost">
              <Link href="/airs">Clear</Link>
            </Button>
          )}
        </form>

        <p className="text-xs text-muted-foreground">
          {filtered
            ? `${register.rows.length.toLocaleString("en-NG")} of ${register.all.length.toLocaleString("en-NG")} approved parks match. The Excel file holds all of them, not just this page.`
            : `${register.all.length.toLocaleString("en-NG")} approved parks.`}
        </p>

        {register.rows.length === 0 ? (
          <EmptyState
            title={filtered ? "No approved park matches" : "No approved parks yet"}
            message={
              filtered
                ? "Try fewer words, or clear the filters."
                : "Parks appear here once the Ministry approves them."
            }
          />
        ) : (
          <Card className="border-border shadow-sm">
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] text-sm">
                  <thead>
                    <tr className="border-b bg-muted/30 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <th className="px-4 py-2.5 text-left">Park</th>
                      <th className="px-3 py-2.5 text-left">ASIN</th>
                      <th className="px-3 py-2.5 text-left">Owner / manager</th>
                      <th className="px-3 py-2.5 text-left">Location</th>
                      <th className="px-3 py-2.5 text-left">Approval</th>
                      <th className="px-3 py-2.5 text-right">Monthly fee</th>
                      <th className="px-4 py-2.5 text-left">Valid until</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((r) => (
                      <tr key={r.id} className="align-top">
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground">{r.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {[r.parkId, r.operator].filter(Boolean).join(" · ") || "—"}
                          </p>
                        </td>
                        <td className="px-3 py-3 font-mono text-xs text-muted-foreground">
                          {r.asin || "—"}
                        </td>
                        <td className="px-3 py-3">
                          <p className="text-foreground">{r.owner || "—"}</p>
                          <p className="text-xs text-muted-foreground">
                            {[r.phone, r.email].filter(Boolean).join(" · ")}
                          </p>
                        </td>
                        <td className="px-3 py-3 text-muted-foreground">
                          <p>{[r.townCity, r.lga].filter(Boolean).join(", ") || "—"}</p>
                          {r.address && <p className="text-xs">{r.address}</p>}
                        </td>
                        <td className="px-3 py-3 text-muted-foreground">{r.approval}</td>
                        <td className="px-3 py-3 text-right font-medium tabular-nums text-foreground">
                          {formatNaira(r.monthlyFeeKobo)}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">
                          {fmtDateShort(r.validUntil)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        )}

        <Pagination
          page={current}
          totalPages={totalPages}
          baseUrl="/airs"
          searchParams={paging}
        />

        <p className="text-xs text-muted-foreground">
          Monthly fee is the amount set when the park was approved. The Excel file
          also carries the assessed registration fee, approval date and permit
          number.
        </p>
      </section>
    </div>
  );
}
