/** Community-report helpers used by the route and unit tests. */

/** ~111m grid — do not return or store street-level pins on community reports. */
export function snapReportCoord(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function canCreateCommunityReport(roles: string[]): boolean {
  return roles.some(
    (role) => role === 'parent' || role === 'guardian' || role === 'school_admin',
  );
}

/** Different adults who must flag a report before it is no longer shown. */
const FLAGS_TO_HIDE = 3;

/** SQL condition for the community reports that are currently shown. */
export const REPORT_IS_LIVE = `
  community_reports.status IN ('active', 'verified')
  AND community_reports.expires_at > now()
  AND (SELECT COUNT(DISTINCT f.user_id) FROM community_report_flags f
       JOIN user_roles r ON r.user_id = f.user_id AND r.role <> 'child'
       WHERE f.report_id = community_reports.id) < ${FLAGS_TO_HIDE}`;

export function canRemoveAnyCommunityReport(roles: string[]): boolean {
  return roles.includes('school_admin');
}

export function canVerifyCommunityReport(roles: string[]): boolean {
  return roles.some((role) => role === 'parent' || role === 'school_admin');
}

export type ReportRow = {
  id: string;
  category: string;
  note: string | null;
  status: string;
  expires_at: Date | string;
  created_at: Date | string;
  verified_at: Date | string | null;
  lat: number | string;
  lng: number | string;
  /** Whether the reader created it. */
  mine: boolean;
};

/** Public payload: no reporter id/name and snapped coordinates only. */
export function publicReportPayload(row: ReportRow): {
  id: string;
  category: string;
  note: string | null;
  status: string;
  expires_at: Date | string;
  created_at: Date | string;
  verified_at: Date | string | null;
  lat: number;
  lng: number;
  mine: boolean;
} {
  return {
    id: row.id,
    category: row.category,
    note: row.note,
    status: row.status,
    expires_at: row.expires_at,
    created_at: row.created_at,
    verified_at: row.verified_at,
    lat: snapReportCoord(Number(row.lat)),
    lng: snapReportCoord(Number(row.lng)),
    mine: row.mine,
  };
}
