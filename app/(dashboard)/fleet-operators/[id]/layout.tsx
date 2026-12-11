import { db } from "@/lib/db";
import { DeactivatedNotice } from "@/components/deactivation/deactivated-notice";

export default async function FleetOperatorLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const company = await db.massTransitCompany.findUnique({
    where: { id },
    select: {
      id: true,
      companyName: true,
      contactUserId: true,
      deactivatedAt: true,
      deactivatedByUserId: true,
      deactivationReason: true,
      deactivationSnapshot: true,
    },
  });

  if (!company?.deactivatedAt) return children;

  return (
    <DeactivatedNotice
      kind="company"
      record={{ ...company, name: company.companyName, deactivatedAt: company.deactivatedAt }}
    />
  );
}
