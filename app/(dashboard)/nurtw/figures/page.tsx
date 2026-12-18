import { requireRole } from "@/lib/auth";
import { NURTW_FIGURES_ROLES } from "@/lib/nurtw-roles";
import {
  askNurtwMetadata,
  askNurtwTotal,
  type NurtwFilters,
  type NurtwTotal,
} from "@/lib/nurtw";
import { Button } from "@/components/ui/button";
import { StatCard } from "@/components/ui/misc";
import { AlertCircle } from "lucide-react";
import Link from "next/link";

export const metadata = {
  title: "NURTW Vehicle Figures — Ministry of Transport",
};

interface PageProps {
  searchParams: Promise<{ zone?: string; branch?: string; category?: string; period?: string }>;
}

const PERIOD = /^\d{4}(-(0[1-9]|1[0-2]|Q[1-4]))?$/;
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** The year, quarters and months NURTW will count: only ones that have begun. */
function periodOptions(now = new Date()) {
  const lagos = new Date(now.toLocaleString("en-US", { timeZone: "Africa/Lagos" }));
  const year = lagos.getFullYear();
  const month = lagos.getMonth(); // 0-based
  const quarters = Array.from({ length: Math.floor(month / 3) + 1 }, (_, i) => ({
    value: `${year}-Q${i + 1}`,
    label: `Quarter ${i + 1}, ${year}`,
  }));
  const months = Array.from({ length: month + 1 }, (_, i) => ({
    value: `${year}-${String(i + 1).padStart(2, "0")}`,
    label: `${MONTHS[i]} ${year}`,
  })).reverse();
  return {
    years: [year, year - 1].map((y) => ({ value: String(y), label: `Whole of ${y}` })),
    quarters: quarters.reverse(),
    months,
  };
}

function show(total: NurtwTotal) {
  if (total.count === "SUPPRESSED") return { value: "Fewer than 25", note: "NURTW holds back small totals" };
  const value = total.count.toLocaleString("en-NG");
  return total.roundedTo
    ? { value: `About ${value}`, note: `Rounded to the nearest ${total.roundedTo}` }
    : { value, note: "Exact total" };
}

const asOf = (iso: string | null) =>
  iso
    ? `As at ${new Date(iso).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "Africa/Lagos" })}`
    : null;

/**
 * How many vehicles the National Union of Road Transport Workers holds on its
 * register, read from their API. Counts only: the API names no vehicle, driver
 * or member, and the Ministry cannot browse their records from here.
 *
 * Opening the page asks NURTW for the exact total and the list of zones,
 * branches and categories. Choosing filters asks for one more figure. Nothing
 * else is requested, and nothing is kept: NURTW's limits are shared by the
 * whole Ministry.
 */
export default async function NurtwFiguresPage({ searchParams }: PageProps) {
  await requireRole(NURTW_FIGURES_ROLES);
  const sp = await searchParams;

  const [exact, meta] = await Promise.all([askNurtwTotal(), askNurtwMetadata()]);

  // Only filters NURTW itself listed, or a well-formed period, are sent on:
  // anything else would be refused and is not worth a request.
  const known = (list: { value: string }[], v?: string) =>
    v && list.some((o) => o.value === v) ? v : undefined;
  const zones = meta.ok ? meta.metadata.zones : [];
  const branches = meta.ok ? meta.metadata.branches : [];
  const categories = meta.ok ? meta.metadata.categories : [];
  const filters: NurtwFilters = {
    zoneId: known(zones, sp.zone),
    branchId: known(branches, sp.branch),
    vehicleCategory: known(categories, sp.category),
    period: sp.period && PERIOD.test(sp.period) ? sp.period : undefined,
  };
  const both = Boolean(filters.zoneId && filters.branchId);
  const chosen = Object.values(filters).some(Boolean);
  const filtered = chosen && !both ? await askNurtwTotal(filters) : null;

  const periods = periodOptions();
  const select = "h-10 rounded-lg border border-border bg-background px-3 text-sm";

  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <div>
        <h1
          className="text-2xl font-bold text-foreground"
          style={{ fontFamily: "var(--font-display)" }}>
          NURTW Vehicle Figures
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          How many vehicles the National Union of Road Transport Workers holds on
          its own register, as NURTW reports them. These are NURTW&apos;s counts,
          not the Ministry&apos;s, and NURTW does not let us list or open its
          vehicles from here.
        </p>
      </div>

      {!exact.ok ? (
        <div className="flex items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 p-4">
          <AlertCircle className="h-5 w-5 shrink-0 text-destructive" />
          <div className="text-sm">
            <p className="font-medium text-foreground">{exact.error}</p>
            {exact.reference && (
              <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                Reference: {exact.reference}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <StatCard
            label="Vehicles on the NURTW register"
            value={show(exact.total).value}
            delta={asOf(exact.total.asOf) ?? show(exact.total).note}
          />
        </div>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Narrow the figure
        </h2>

        {!meta.ok ? (
          <p className="text-sm text-muted-foreground">
            The list of zones, branches and categories is not available right now
            ({meta.error}).
          </p>
        ) : (
          <form method="GET" action="/nurtw/figures" className="flex flex-wrap gap-2">
            <select name="zone" defaultValue={filters.zoneId ?? ""} aria-label="Zone" className={select}>
              <option value="">Any zone</option>
              {zones.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <select name="branch" defaultValue={filters.branchId ?? ""} aria-label="Branch" className={select}>
              <option value="">Any branch</option>
              {branches.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <select
              name="category"
              defaultValue={filters.vehicleCategory ?? ""}
              aria-label="Vehicle category"
              className={select}>
              <option value="">Any vehicle category</option>
              {categories.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <select name="period" defaultValue={filters.period ?? ""} aria-label="Period" className={select}>
              <option value="">Any time</option>
              <optgroup label="Year">
                {periods.years.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </optgroup>
              <optgroup label="Quarter">
                {periods.quarters.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </optgroup>
              <optgroup label="Month">
                {periods.months.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </optgroup>
            </select>
            <Button type="submit" size="sm" className="h-10">Show figure</Button>
            {chosen && (
              <Button asChild variant="ghost" size="sm" className="h-10">
                <Link href="/nurtw/figures">Clear</Link>
              </Button>
            )}
          </form>
        )}
        <p className="text-xs text-muted-foreground">
          Choose a zone or a branch, not both. Each time you press Show figure,
          NURTW is asked once, and every request counts towards a limit shared by
          the whole Ministry.
        </p>

        {both && (
          <p className="text-sm text-amber-600">
            Choose a zone or a branch, not both.
          </p>
        )}

        {filtered && !filtered.ok && (
          <div className="flex items-start gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 p-4">
            <AlertCircle className="h-5 w-5 shrink-0 text-destructive" />
            <p className="text-sm font-medium text-foreground">{filtered.error}</p>
          </div>
        )}

        {filtered?.ok && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <StatCard
              label="Vehicles matching your choice"
              value={show(filtered.total).value}
              delta={[show(filtered.total).note, asOf(filtered.total.asOf)].filter(Boolean).join(" · ")}
            />
          </div>
        )}
      </section>

      <p className="max-w-2xl border-t border-border pt-4 text-xs text-muted-foreground">
        {(exact.ok && exact.total.limitation) ||
          "These are counts of vehicles NURTW has admitted to an external total. They say nothing about any one vehicle, its owner, driver, dues or declaration."}{" "}
        Totals under 25 are not shown, and other filtered totals are rounded, so
        one figure cannot be subtracted from another to find a small one.
      </p>
    </div>
  );
}
