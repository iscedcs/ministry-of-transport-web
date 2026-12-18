import { FileSpreadsheet } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * "Export to Excel" — a plain link to a route that answers with an .xlsx file.
 * A real <a>, not next/link: the browser should download it, not navigate.
 *
 * `params` carries the screen's current search and filters, so the file holds
 * what the officer is looking at, whole, not just the page they are on.
 */
export function ExportExcelButton({
  href,
  params = {},
  label = "Export to Excel",
}: {
  href: string;
  params?: Record<string, string | undefined>;
  label?: string;
}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) qs.set(key, value);
  }
  const url = qs.size > 0 ? `${href}?${qs.toString()}` : href;

  return (
    <Button asChild variant="outline" size="sm">
      <a href={url} download>
        <FileSpreadsheet className="h-4 w-4" />
        {label}
      </a>
    </Button>
  );
}
