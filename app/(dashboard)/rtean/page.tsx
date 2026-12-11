import { redirect } from "next/navigation";
import { getSession, authorize } from "@/lib/auth";
import { getRteanViewRoles, getRteanWriteRoles } from "@/lib/rtean-roles";
import { getRteanVehicles, getRteanDrivers } from "@/app/actions/rtean";
import type { CvrRegistrationStatus } from "@prisma/client";
import RteanVehiclesClient from "./rtean-client";

export const metadata = {
  title: "RTEAN Vehicles — Ministry of Transport",
};

interface PageProps {
  searchParams: Promise<{
    tab?: string;
    page?: string;
    q?: string;
    status?: string;
  }>;
}

export default async function RteanVehiclesPage({ searchParams }: PageProps) {
  const session = await getSession();
  if (!session) redirect("/login");

  const viewRoles = await getRteanViewRoles();
  const authz = await authorize(viewRoles);
  if (!authz.ok) redirect("/unauthorized");

  const writeRoles = await getRteanWriteRoles();
  const canWrite = writeRoles.includes(session.role);

  const sp = await searchParams;
  const activeTab = sp.tab === "drivers" ? "drivers" : "vehicles";
  const page = Math.max(1, Number(sp.page) || 1);
  const searchQuery = sp.q ?? "";
  const statusFilter =
    sp.status === "REGISTERED" || sp.status === "IDENTIFIED"
      ? (sp.status as CvrRegistrationStatus)
      : undefined;

  const [vehiclesRes, driversRes] = await Promise.all([
    getRteanVehicles({
      page,
      search: searchQuery,
      status: statusFilter,
    }),
    getRteanDrivers({
      page,
      search: searchQuery,
    }),
  ]);

  const vehiclesOk = vehiclesRes.success;
  const driversOk = driversRes.success;

  const vehicles = vehiclesOk ? vehiclesRes.vehicles : [];
  const drivers = driversOk ? driversRes.drivers : [];

  const stats = {
    total: vehiclesOk ? vehiclesRes.stats.total : 0,
    identified: vehiclesOk ? vehiclesRes.stats.identified : 0,
    pendingVin: vehiclesOk ? vehiclesRes.stats.pendingVin : 0,
    driverTotal: driversOk ? driversRes.pagination.total : 0,
  };

  const pagination =
    activeTab === "vehicles" && vehiclesOk
      ? vehiclesRes.pagination
      : activeTab === "drivers" && driversOk
      ? driversRes.pagination
      : { page: 1, pageSize: 25, total: 0, totalPages: 1 };

  return (
    <RteanVehiclesClient
      vehicles={vehicles}
      drivers={drivers}
      stats={stats}
      pagination={pagination}
      activeTab={activeTab}
      statusFilter={statusFilter}
      searchQuery={searchQuery}
      userRole={session.role}
      canWrite={canWrite}
    />
  );
}
