import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { getSession } from "@/lib/auth";
import { getStickerUsage } from "@/lib/sticker-usage";
import { Card, CardContent } from "@/components/ui/card";
import { StatCard } from "@/components/ui/misc";

export const metadata = {
  title: "Sticker Usage — Ministry of Transport",
};

const n = (v: number) => v.toLocaleString("en-NG");

function vsLast(thisMonth: number, lastMonth: number) {
  if (lastMonth === 0) return thisMonth === 0 ? "same as last month" : "none last month";
  const diff = thisMonth - lastMonth;
  if (diff === 0) return "same as last month";
  return `${diff > 0 ? "+" : "−"}${n(Math.abs(diff))} vs last month`;
}

/**
 * How many stickers were bound to vehicles and vessels each month, per service.
 * Opened from the System Admin dashboard.
 */
export default async function StickerUsagePage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const report = await getStickerUsage();
  if (!report) redirect("/unauthorized");

  const { services, months, thisMonth, lastMonth, beforeTracking } = report;
  const maxAssigned = Math.max(1, ...months.map((m) => m.assigned));
  const beforeTotal = beforeTracking.reduce((s, b) => s + b.count, 0);

  return (
    <div className="flex max-w-6xl flex-col gap-8">
      <div className="flex flex-col gap-3">
        <Link
          href="/dashboard"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" />
          Back to dashboard
        </Link>
        <div>
          <h1
            className="text-2xl font-bold text-foreground"
            style={{ fontFamily: "var(--font-display)" }}>
            Sticker Usage
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Stickers put on vehicles and vessels, month by month, for every
            service. A month is counted when a sticker is attached, in Lagos time.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatCard
          label={thisMonth.label}
          value={n(thisMonth.assigned)}
          delta={`assigned · ${vsLast(thisMonth.assigned, lastMonth.assigned)}`}
        />
        <StatCard
          label={lastMonth.label}
          value={n(lastMonth.assigned)}
          delta="assigned"
        />
        <StatCard
          label="Tracked so far"
          value={n(report.assignedAllTime)}
          delta={
            report.trackingSince
              ? `since ${months.find((m) => m.month === report.trackingSince)?.label ?? report.trackingSince}`
              : "nothing recorded yet"
          }
        />
        <StatCard
          label="Before tracking"
          value={n(beforeTotal)}
          delta="no assignment date on record"
        />
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          Assigned per month
        </h2>
        <Card className="border-border shadow-sm">
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-sm">
                <thead>
                  <tr className="border-b bg-muted/30 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <th className="px-4 py-2.5 text-left">Month</th>
                    {services.map((s) => (
                      <th key={s.key} className="px-3 py-2.5 text-right">
                        {s.label}
                      </th>
                    ))}
                    <th className="px-3 py-2.5 text-right">Total</th>
                    <th className="px-4 py-2.5 text-right">Removed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {months.map((m) => (
                    <tr key={m.month}>
                      <td className="px-4 py-3 font-medium text-foreground">{m.label}</td>
                      {services.map((s) => (
                        <td
                          key={s.key}
                          className="px-3 py-3 text-right tabular-nums text-muted-foreground">
                          {m.byService[s.key] ? n(m.byService[s.key]) : "–"}
                        </td>
                      ))}
                      <td className="px-3 py-3">
                        <div className="flex items-center justify-end gap-2">
                          <div
                            role="img"
                            aria-label={`${m.label}: ${m.assigned} assigned`}
                            className="hidden h-2 w-20 overflow-hidden rounded-full bg-secondary lg:block">
                            <div
                              className="h-full rounded-full bg-primary"
                              style={{ width: `${Math.round((m.assigned / maxAssigned) * 100)}%` }}
                            />
                          </div>
                          <span className="w-12 text-right font-semibold tabular-nums text-foreground">
                            {n(m.assigned)}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">
                        {m.removed ? n(m.removed) : "–"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
        <p className="text-xs text-muted-foreground">
          Shows the last {months.length} month{months.length === 1 ? "" : "s"}. “Removed”
          counts stickers taken off a vehicle in that month; putting the same
          sticker straight back is not counted.
        </p>
      </section>

      {beforeTracking.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            Assigned before tracking began
          </h2>
          <Card className="border-border shadow-sm">
            <CardContent className="p-4">
              <p className="mb-3 text-xs text-muted-foreground">
                These stickers are on vehicles now, but no date was kept for when
                they were attached, so they cannot be placed in a month. Anything
                attached from now on is dated automatically.
              </p>
              <ul className="flex flex-wrap gap-2">
                {beforeTracking.map((b) => (
                  <li
                    key={b.key}
                    className="rounded-lg border border-border px-2.5 py-1 text-xs text-foreground">
                    {b.label}{" "}
                    <span className="font-semibold text-muted-foreground">{n(b.count)}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </section>
      )}
    </div>
  );
}
