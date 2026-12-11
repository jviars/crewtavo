type Row = Record<string, any>;

/**
 * Memberships as PostgREST answers a read that embeds their custom role (lib/auth.ts
 * MEMBERSHIP_ROLE, which requireCompany reads): each with `custom_role`, its role's areas from
 * `roles`, or null when it has none. Other reads, and other tables, come back as they were.
 */
export function embedCustomRoles(table: string, select: string | null | undefined, rows: Row[], roles: Row[] = []): Row[] {
  if (table !== "memberships" || !select?.includes("custom_role:")) return rows;
  return rows.map((m) => {
    const role = roles.find((r) => r.id === m.role_id && (r.company_id === undefined || m.company_id === undefined || r.company_id === m.company_id));
    return { ...m, custom_role: role ? { permissions: role.permissions } : null };
  });
}
