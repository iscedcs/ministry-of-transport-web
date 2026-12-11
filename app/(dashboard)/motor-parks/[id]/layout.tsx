import { db } from "@/lib/db";
import { DeactivatedNotice } from "@/components/deactivation/deactivated-notice";

export default async function MotorParkLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const park = await db.motorPark.findUnique({
    where: { id },
    select: {
      id: true,
      businessName: true,
      contactUserId: true,
      deactivatedAt: true,
      deactivatedByUserId: true,
      deactivationReason: true,
      deactivationSnapshot: true,
    },
  });

  if (!park?.deactivatedAt) return children;

  return (
    <DeactivatedNotice
      kind="park"
      record={{ ...park, name: park.businessName, deactivatedAt: park.deactivatedAt }}
    />
  );
}
