import type { User } from '../models/user.js'

/**
 * The SQL conditions that hide explicit or tag-restricted media from a user, applied to a books or podcasts row
 * (`alias`). Mirrors upstream's getUserPermissionBookWhereQuery / getUserPermissionPodcastWhereQuery.
 */
export function mediaPermissionWhere(user: User, alias: string): { sql: string[]; params: unknown[] } {
  const sql: string[] = []
  const params: unknown[] = []
  const p = user.permissions ?? ({} as User['permissions'])
  const canExplicit = !!p.accessExplicitContent && user.isActive
  if (!canExplicit) sql.push(`${alias}.explicit = 0`)

  const selected = p.itemTagsSelected ?? []
  if (!p.accessAllTags && !p.selectedTagsNotAccessible && !selected.length) {
    sql.push('0')
  } else if (!p.accessAllTags && selected.length) {
    const inList = selected.map(() => '?').join(', ')
    const count = `(SELECT count(*) FROM json_each(${alias}.tags) WHERE json_valid(${alias}.tags) AND json_each.value IN (${inList}))`
    sql.push(p.selectedTagsNotAccessible ? `${count} = 0` : `${count} >= 1`)
    params.push(...selected)
  }
  return { sql, params }
}

export const hasMediaRestrictions = (user: User) => mediaPermissionWhere(user, 'x').sql.length > 0
