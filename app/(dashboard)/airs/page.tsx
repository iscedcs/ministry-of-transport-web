import { requireRole } from "@/lib/auth";
import { AIRS_PAGE_ROLES } from "@/lib/airs-roles";
import {
  getApprovedParkRegister,
  getPayerRegister,
  getVehicleCounts,
  summarise,
  type PayerKind,
} from "@/lib/airs-register";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState, StatCard } from "@/components/ui/misc";
import { ExportExcelButton } from "@/components/export-excel-button";
import { fmtDateShort, formatNaira } from "@/lib/utils/format";
import Link from "next/link";

export const metadata = {
  title: "Approved Items — Ministry of Transport",
};

const PER_PAGE = 25;

const TABS = [
  { kind: "parks", label: "Motor parks" },
  { kind: "mass-transit", label: "Mass transit companies" },
  { kind: "logistics", label: "Logistics" },
] as const;
type Kind = (typeof TABS)[number]["kind"];

interface PageProps {
  searchParams: Promise<{ kind?: string; q?: string; lga?: string; page?: string }>;
}

/**
 * The one page an AIRS officer has: everything the Ministry has approved that
 * carries a fee — motor parks, mass transit companies and logistics operators —
 * with who runs it, where it is and what it pays, and a download for each list.
 * The two administrators can open it too, to see exactly what AIRS sees.
 */
export default async function AirsPage({ searchParams }: PageProps) {
  await requireRole(AIRS_PAGE_ROLES);

  const sp = await searchParams;
  const kind: Kind = TABS.some((t) => t.kind === sp.kind) ? (sp.kind as Kind) : "parks";
  const q = (sp.q ?? "").trim().slice(0, 100);
  const lga = kind === "parks" ? (sp.lga ?? "").trim().slice(0, 100) : "";
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const tabLabel = TABS.find((t) => t.kind === kind)!.label;

  const paging: Record<string, string> = {};
  if (kind !== "parks") paging.kind = kind;
  if (q) paging.q = q;
  if (lga) paging.lga = lga;
  const exportParams = { kind: kind === "parks" ? undefined : kind, q, lga };
  const filtered = Boolean(q || lga);

  return (
    <div className="flex max-w-7xl flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1
            className="text-2xl font-bold text-foreground"
            style={{ fontFamily: "var(--font-display)" }}>
            Approved Items
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Everything the Ministry of Transport has approved that carries a
            monthly fee: who runs it, where it is and what it pays. Download each
            list as an Excel file to print or send on.
          </p>
        </div>
        <ExportExcelButton href="/airs/export" params={exportParams} />
      </div>

      <nav aria-label="Lists" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Link
            key={t.kind}
            href={t.kind === "parks" ? "/airs" : `/airs?kind=${t.kind}`}
            aria-current={t.kind === kind ? "page" : undefined}
            className={`rounded-xl px-4 py-2 text-sm font-semibold transition-colors ${
              t.kind === kind
                ? "bg-primary text-primary-foreground"
                : "bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}>
            {t.label}
          </Link>
        ))}
      </nav>

      {kind === "parks" ? (
        <ParksList q={q} lga={lga} page={page} paging={paging} filtered={filtered} />
      ) : (
        <PayerList kind={kind} label={tabLabel} q={q} page={page} paging={paging} filtered={filtered} />
      )}
    </div>
  );
}

// ── Motor parks ─────────────────────────────────────────────────────────────

async function ParksList({
  q,
  lga,
  page,
  paging,
  filtered,
}: {
  q: string;
  lga: string;
  page: number;
  paging: Record<string, string>;
  filtered: boolean;
}) {
  const [register, vehicles] = await Promise.all([
    getApprovedParkRegister({ q, lga }),
    getVehicleCounts(),
  ]);

  const totals = summarise(register.all);
  const vehicleTotal = vehicles.reduce((n, v) => n + v.count, 0);
  const terminals = register.all.filter((r) => r.type === "Mass transit terminal").length;

  const totalPages = Math.max(1, Math.ceil(register.rows.length / PER_PAGE));
  const current = Math.min(page, totalPages);
  const rows = register.rows.slice((current - 1) * PER_PAGE, current * PER_PAGE);

  return (
    <>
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
          {terminals > 0 &&
            ` ${terminals.toLocaleString("en-NG")} of them are mass transit terminals, marked in the Type column; each carries its company's monthly fee.`}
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
                          {r.type === "Mass transit terminal" && (
                            <span className="mt-1 inline-block rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                              Mass transit terminal
                            </span>
                          )}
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
    </>
  );
}

// ── Mass transit companies and logistics ────────────────────────────────────

async function PayerList({
  kind,
  label,
  q,
  page,
  paging,
  filtered,
}: {
  kind: PayerKind;
  label: string;
  q: string;
  page: number;
  paging: Record<string, string>;
  filtered: boolean;
}) {
  const register = await getPayerRegister(kind, { q });
  const isMassTransit = kind === "mass-transit";
  const unit = isMassTransit ? "Terminals" : "Vehicles";

  const monthly = register.all.reduce((n, r) => n + (r.monthlyFeeKobo ?? 0), 0);
  const noFee = register.all.filter((r) => r.monthlyFeeKobo === null).length;
  const units = register.all.reduce((n, r) => n + r.units, 0);

  const totalPages = Math.max(1, Math.ceil(register.rows.length / PER_PAGE));
  const current = Math.min(page, totalPages);
  const rows = register.rows.slice((current - 1) * PER_PAGE, current * PER_PAGE);

  return (
    <section className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <StatCard
          label={`Approved ${isMassTransit ? "companies" : "operators"}`}
          value={register.all.length.toLocaleString("en-NG")}
          delta={`${register.all.filter((r) => r.approval !== "Approved").length} on temporary approval`}
        />
        <StatCard
          label={isMassTransit ? "Approved terminals" : "Declared vehicles"}
          value={units.toLocaleString("en-NG")}
          delta="across the list"
        />
        <StatCard
          label={isMassTransit ? "Monthly fee, per company" : "Monthly fees"}
          value={formatNaira(monthly)}
          delta={noFee > 0 ? `${noFee} with no fee set` : "across the list"}
        />
      </div>

      {isMassTransit && (
        <p className="max-w-3xl rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
          This list shows each company once. Each company&apos;s terminals are also
          on the Motor parks list, each carrying the same monthly fee, so do not
          add the two lists together.
        </p>
      )}

      <form method="GET" action="/airs" className="flex flex-wrap gap-2">
        <input type="hidden" name="kind" value={kind} />
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder={`Search ${label.toLowerCase()} by name, ASIN, phone…`}
          aria-label={`Search ${label.toLowerCase()}`}
          className="h-10 w-full max-w-md rounded-lg border border-border bg-background px-3 text-sm"
        />
        <Button type="submit" variant="outline">
          Search
        </Button>
        {filtered && (
          <Button asChild variant="ghost">
            <Link href={`/airs?kind=${kind}`}>Clear</Link>
          </Button>
        )}
      </form>

      <p className="text-xs text-muted-foreground">
        {filtered
          ? `${register.rows.length.toLocaleString("en-NG")} of ${register.all.length.toLocaleString("en-NG")} match. The Excel file holds all of them, not just this page.`
          : `${register.all.length.toLocaleString("en-NG")} approved.`}
      </p>

      {register.rows.length === 0 ? (
        <EmptyState
          title={filtered ? "Nothing matches" : "Nothing approved yet"}
          message={
            filtered
              ? "Try fewer words, or clear the search."
              : "Items appear here once the Ministry approves them."
          }
        />
      ) : (
        <Card className="border-border shadow-sm">
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-sm">
                <thead>
                  <tr className="border-b bg-muted/30 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <th className="px-4 py-2.5 text-left">{isMassTransit ? "Company" : "Operator"}</th>
                    <th className="px-3 py-2.5 text-left">ASIN / CAC</th>
                    <th className="px-3 py-2.5 text-left">Contact</th>
                    <th className="px-3 py-2.5 text-left">Address</th>
                    <th className="px-3 py-2.5 text-right">{unit}</th>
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
                          {[r.type, r.permitNumber].filter(Boolean).join(" · ")}
                        </p>
                      </td>
                      <td className="px-3 py-3 font-mono text-xs text-muted-foreground">
                        <p>{r.asin || "—"}</p>
                        {r.cac && <p>CAC {r.cac}</p>}
                      </td>
                      <td className="px-3 py-3">
                        <p className="text-foreground">{r.contact || "—"}</p>
                        <p className="text-xs text-muted-foreground">
                          {[r.phone, r.email].filter(Boolean).join(" · ")}
                        </p>
                      </td>
                      <td className="px-3 py-3 text-muted-foreground">{r.address || "—"}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-foreground">
                        {r.units.toLocaleString("en-NG")}
                      </td>
                      <td className="px-3 py-3 text-muted-foreground">{r.approval}</td>
                      <td className="px-3 py-3 text-right font-medium tabular-nums text-foreground">
                        {formatNaira(r.monthlyFeeKobo)}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">{fmtDateShort(r.validUntil)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <Pagination page={current} totalPages={totalPages} baseUrl="/airs" searchParams={paging} />
    </section>
  );
}
