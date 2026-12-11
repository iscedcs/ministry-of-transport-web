"use client";

/**
 * Dashboard Topbar — Ministry of Transport Platform
 * Sticky header bar rendered above main content with mobile hamburger trigger.
 */

import type { UserRole } from "@prisma/client";
import Image from "next/image";
import Form from "next/form";
import Link from "next/link";
import { Avatar } from "@/components/ui/misc";
import { logout } from "@/app/actions/auth";
import { LogOut, Menu, Search } from "lucide-react";
import { ROLE_LABELS } from "@/lib/utils/labels";
import { SEARCH_ROLES } from "@/lib/search-roles";
import { useMobileMenu } from "./mobile-menu-context";

export function DashboardTopbar({
  role,
  userId,
}: {
  role: UserRole;
  userId: string;
}) {
  const { toggle } = useMobileMenu();

  return (
    <header className="h-16 border-b border-border/50 bg-card flex items-center px-4 sm:px-6 gap-3 sm:gap-4 flex-shrink-0 sticky top-0 z-30">
      {/* Mobile Hamburger Trigger */}
      <button
        onClick={toggle}
        className="md:hidden p-2 -ml-1 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
        aria-label="Toggle navigation menu"
      >
        <Menu className="w-5 h-5" />
      </button>

      {/* Mobile Branding */}
      <div className="flex items-center gap-2 md:hidden">
        <Image
          width={32}
          height={32}
          src="/anambra_mot_logo.png"
          alt="Anambra MOT"
          className="w-7 h-7 object-contain"
        />
        <span className="font-bold text-sm text-foreground tracking-tight" style={{ fontFamily: "var(--font-display)" }}>
          MOT Portal
        </span>
      </div>

      {SEARCH_ROLES.includes(role) && (
        <Form action="/search" className="relative hidden sm:block w-full max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            name="q"
            required
            maxLength={100}
            aria-label="Search all records"
            placeholder="Search name, plate, ASIN, phone…"
            className="h-9 w-full rounded-xl border border-border bg-background pl-9 pr-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/40"
          />
        </Form>
      )}

      <div className="flex-1" />

      <div className="flex items-center gap-2 sm:gap-3">
        {/* No room for the box on a phone; the icon opens the search page. */}
        {SEARCH_ROLES.includes(role) && (
          <Link
            href="/search"
            aria-label="Search all records"
            className="sm:hidden p-2 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted">
            <Search className="h-5 w-5" />
          </Link>
        )}
        <p className="text-xs text-muted-foreground hidden sm:block">
          {ROLE_LABELS[role]}
        </p>
        <Avatar name={userId} size="sm" />
        <form action={logout}>
          <button
            type="submit"
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2 py-1.5 rounded-lg hover:bg-muted cursor-pointer"
            title="Sign out"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </form>
      </div>
    </header>
  );
}
