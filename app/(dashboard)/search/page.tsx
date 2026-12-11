/**
 * Staff search — one box over every register the signed-in role can see.
 * The same box sits in the top bar of every dashboard page.
 */
import Form from "next/form";
import Link from "next/link";
import { Search } from "lucide-react";
import { requireRole } from "@/lib/auth";
import { globalSearch, SEARCH_MIN_LENGTH, type SearchHit } from "@/lib/global-search";
import { SEARCH_ROLES } from "@/lib/search-roles";

export const metadata = {
  title: "Search — Ministry of Transport",
};

function HitSummary({ hit }: { hit: SearchHit }) {
  return (
    <>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-foreground break-words">{hit.title}</p>
        <p className="text-xs text-muted-foreground mt-0.5 break-words">{hit.detail}</p>
      </div>
      {hit.status && (
        <span className="shrink-0 rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
          {hit.status}
        </span>
      )}
    </>
  );
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const session = await requireRole(SEARCH_ROLES);
  const { q } = await searchParams;
  const query = (typeof q === "string" ? q : "").trim();
  const { searched, results } = await globalSearch(query, session.role);
  const tooShort = query.length < SEARCH_MIN_LENGTH;

  return (
    <div className="flex flex-col gap-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Search</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Name, plate number, ASIN, phone, CAC, permit, sticker or chassis number.
        </p>
      </div>

      <Form action="/search" className="flex gap-2">
        <input
          // Remount when the query changes from the top bar.
          key={query}
          type="search"
          name="q"
          defaultValue={query}
          autoFocus
          maxLength={100}
          aria-label="Search all records"
          placeholder="e.g. AWK123XA, Okeke, 0803…"
          className="h-11 min-w-0 flex-1 rounded-xl border border-border bg-card px-4 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/40"
        />
        <button
          type="submit"
          className="flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground cursor-pointer">
          <Search className="h-4 w-4" />
          <span className="hidden sm:inline">Search</span>
        </button>
      </Form>

      {tooShort ? (
        <div className="rounded-2xl border border-border/60 bg-card p-6 text-sm text-muted-foreground">
          {query ? (
            <p>Type at least {SEARCH_MIN_LENGTH} characters.</p>
          ) : searched.length ? (
            <p>You can search: {searched.join(", ")}.</p>
          ) : (
            <p>Your role has no records to search.</p>
          )}
        </div>
      ) : results.length === 0 ? (
        <div className="rounded-2xl border border-border/60 bg-card p-6 text-sm text-muted-foreground">
          <p className="text-foreground">Nothing found for “{query}”.</p>
          {searched.length > 0 && <p className="mt-1">Searched: {searched.join(", ")}.</p>}
        </div>
      ) : (
        results.map((section) => (
          <section key={section.label}>
            <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              {section.label} ({section.hits.length}
              {section.more ? "+" : ""})
            </h2>
            <ul className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card">
              {section.hits.map((hit) => (
                <li key={hit.id}>
                  {hit.href ? (
                    <Link
                      href={hit.href}
                      className="flex items-start justify-between gap-4 p-4 hover:bg-muted/30">
                      <HitSummary hit={hit} />
                    </Link>
                  ) : (
                    <div className="flex items-start justify-between gap-4 p-4">
                      <HitSummary hit={hit} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {section.more && (
              <p className="mt-1.5 text-xs text-muted-foreground">
                More matches not shown. Type more to narrow it down.
              </p>
            )}
          </section>
        ))
      )}
    </div>
  );
}
