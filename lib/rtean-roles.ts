/**
 * RTEAN (Road Transport Employers Association of Nigeria) — permission helpers.
 *
 * RTEAN is its own register, but the same people run it as commercial vehicle
 * registration, so these deliberately return the CVR roles, including any a
 * System Admin has added through the "cvr.access.extraRoles" and
 * "cvr.vin.roles" settings. Give RTEAN its own lists here if that ever differs.
 */

export {
  getCvrWriteRoles as getRteanWriteRoles,
  getCvrViewRoles as getRteanViewRoles,
  getCvrVinRoles as getRteanVinRoles,
} from "@/lib/cvr-roles";
