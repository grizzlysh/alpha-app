import { AppRole, PlatformRole, Prisma } from '@prisma/client'
import { prisma } from '@config/db'
import { audit, diffFields } from '@utils/audit'
import {
  RoleQueryInput,
  CreateRoleInput,
  UpdateRoleInput,
  SetRolePermissionsInput,
} from './roles.validation'
import { RoleResponse, RoleDetailResponse, RoleDdlItem } from './roles.interface'
import { NotFoundException } from '@exceptions/NotFoundException'
import { ConflictException } from '@exceptions/ConflictException'
import { ForbiddenException } from '@exceptions/ForbiddenException'
import { BadRequestException } from '@exceptions/BadRequestException'
import { PaginationMeta } from '@interfaces/common.interface'

// ── Helpers ───────────────────────────────────────────

const roleSelect = {
  uuid: true,
  name: true,
  type: true,
  pharmacyId: true,
  requiresLicense: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      rolePermissions: { where: { isEnabled: true } },
    },
  },
}

const permissionSelect = {
  uuid: true,
  action: true,
  module: true,
  description: true,
}

const formatResponse = (role: Prisma.RoleGetPayload<{ select: typeof roleSelect }>): RoleResponse => ({
  uuid: role.uuid,
  name: role.name,
  type: role.type,
  isGlobal: role.pharmacyId === null,
  requiresLicense: role.requiresLicense,
  status: role.status,
  permissionCount: role._count?.rolePermissions ?? 0,
  createdAt: role.createdAt,
  updatedAt: role.updatedAt,
})

const checkDuplicate = async (
  name: string,
  pharmacyId: number | null,
  excludeUuid?: string
): Promise<void> => {
  const existing = await prisma.role.findFirst({
    where: {
      name: { equals: name, mode: 'insensitive' },
      pharmacyId,
      deletedAt: null,
      ...(excludeUuid && { NOT: { uuid: excludeUuid } }),
    },
  })
  if (existing) throw new ConflictException('Role with this name already exists')
}

const checkGlobalAccess = (
  pharmacyId: number | null,
  platformRole: PlatformRole | null
): void => {
  if (pharmacyId === null && platformRole !== PlatformRole.PLATFORM_ADMIN) {
    throw new ForbiddenException('Global roles can only be modified by platform admin')
  }
}

const resolvePharmacyId = async (
  pharmacyUuid?: string
): Promise<number | null> => {
  if (!pharmacyUuid) return null

  const pharmacy = await prisma.pharmacy.findFirst({
    where: { uuid: pharmacyUuid, deletedAt: null },
    select: { id: true },
  })

  if (!pharmacy) throw new NotFoundException('Pharmacy not found')

  return pharmacy.id
}

// ── Services ──────────────────────────────────────────

export const getRoles = async (
  pharmacyId: number | null,
  platformRole: PlatformRole | null,
  query: RoleQueryInput
): Promise<{ data: RoleResponse[]; meta: PaginationMeta }> => {
  const { search, status, isGlobal, sortBy, sortOrder, page, limit } = query
  const skip = (page - 1) * limit

  let pharmacyFilter = {}

  if (platformRole === PlatformRole.PLATFORM_ADMIN) {
    if (isGlobal === 'true') pharmacyFilter = { pharmacyId: null }
    else if (isGlobal === 'false') pharmacyFilter = { pharmacyId: { not: null } }
  } else {
    pharmacyFilter = {
      OR: [{ pharmacyId: null }, { pharmacyId }],
    }
    if (isGlobal === 'true') pharmacyFilter = { pharmacyId: null }
    else if (isGlobal === 'false') pharmacyFilter = { pharmacyId }
  }

  const where = {
    ...pharmacyFilter,
    deletedAt: null,
    ...(status && { status }),
    ...(search && {
      name: { contains: search, mode: 'insensitive' as const },
    }),
  }

  const [roles, total] = await prisma.$transaction([
    prisma.role.findMany({
      where,
      select: roleSelect,
      orderBy: [{ pharmacyId: 'asc' }, { [sortBy]: sortOrder }, { id: 'asc' }],
      skip,
      take: limit,
    }),
    prisma.role.count({ where }),
  ])

  const meta: PaginationMeta = {
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  }

  return { data: roles.map(formatResponse), meta }
}

export const getRoleByUuid = async (
  uuid: string,
  pharmacyId: number | null,
  platformRole: PlatformRole | null
): Promise<RoleDetailResponse> => {
  const where =
    platformRole === PlatformRole.PLATFORM_ADMIN
      ? { uuid, deletedAt: null }
      : {
          uuid,
          deletedAt: null,
          OR: [{ pharmacyId: null }, { pharmacyId }],
        }

  const role = await prisma.role.findFirst({
    where,
    select: {
      ...roleSelect,
      rolePermissions: {
        where: { isEnabled: true },
        select: {
          permission: { select: permissionSelect },
        },
        orderBy: { permission: { module: 'asc' } },
      },
    },
  })

  if (!role) throw new NotFoundException('Role not found')

  return {
    ...formatResponse(role),
    permissions: role.rolePermissions.map((rp) => ({
      uuid: rp.permission.uuid,
      name: `${rp.permission.module}.${rp.permission.action}`,
      module: rp.permission.module,
      description: rp.permission.description,
    })),
  }
}

export const createRole = async (
  data: CreateRoleInput,
  pharmacyId: number | null,
  platformRole: PlatformRole | null,
  userId: number
): Promise<RoleResponse> => {
  let resolvedPharmacyId: number | null

  if (platformRole === PlatformRole.PLATFORM_ADMIN) {
    // platform admin: use pharmacyUuid from body or null (global)
    resolvedPharmacyId = data.pharmacyUuid
      ? await resolvePharmacyId(data.pharmacyUuid)
      : null
  } else {
    // pharmacy user: always scoped to their own pharmacy
    resolvedPharmacyId = pharmacyId
  }

  await checkDuplicate(data.name, resolvedPharmacyId)

  const role = await prisma.$transaction(async (tx) => {
    const created = await tx.role.create({
      data: {
        name: data.name,
        type: data.type,
        requiresLicense: data.requiresLicense ?? false,
        pharmacyId: resolvedPharmacyId,
        createdById: userId,
        updatedById: userId,
      },
      select: roleSelect,
    })
    await audit(tx, { action: 'roles.create', entityType: 'role', entityUuid: created.uuid, entityLabel: created.name, pharmacyId: resolvedPharmacyId, metadata: { type: data.type } })
    return created
  })

  return formatResponse(role)
}

export const updateRole = async (
  uuid: string,
  data: UpdateRoleInput,
  pharmacyId: number | null,
  platformRole: PlatformRole | null,
  userId: number
): Promise<RoleResponse> => {
  const existing = await prisma.role.findFirst({
    where: { uuid, deletedAt: null },
    select: { id: true, pharmacyId: true, name: true, requiresLicense: true, status: true },
  })

  if (!existing) throw new NotFoundException('Role not found')

  // global roles: only platform admin
  checkGlobalAccess(existing.pharmacyId, platformRole)

  // pharmacy users: only their own
  if (
    platformRole !== PlatformRole.PLATFORM_ADMIN &&
    existing.pharmacyId !== pharmacyId
  ) {
    throw new ForbiddenException('You can only edit your own pharmacy roles')
  }

  if (data.name) {
    await checkDuplicate(data.name, existing.pharmacyId, uuid)
  }

  const role = await prisma.$transaction(async (tx) => {
    const updated = await tx.role.update({
      where: { id: existing.id },
      data: {
        ...(data.name && { name: data.name }),
        ...(data.requiresLicense !== undefined && { requiresLicense: data.requiresLicense }),
        ...(data.status && { status: data.status }),
        updatedById: userId,
      },
      select: roleSelect,
    })
    const changes = diffFields(
      { name: existing.name, requiresLicense: existing.requiresLicense, status: existing.status },
      { name: data.name || undefined, requiresLicense: data.requiresLicense, status: data.status || undefined }
    )
    if (Object.keys(changes).length > 0) {
      await audit(tx, { action: 'roles.update', entityType: 'role', entityUuid: uuid, entityLabel: existing.name, pharmacyId: existing.pharmacyId ?? pharmacyId, changes })
    }
    return updated
  })

  return formatResponse(role)
}

export const deleteRole = async (
  uuid: string,
  pharmacyId: number | null,
  platformRole: PlatformRole | null,
  userId: number
): Promise<void> => {
  const existing = await prisma.role.findFirst({
    where: { uuid, deletedAt: null },
    select: { id: true, pharmacyId: true },
  })

  if (!existing) throw new NotFoundException('Role not found')

  checkGlobalAccess(existing.pharmacyId, platformRole)

  if (
    platformRole !== PlatformRole.PLATFORM_ADMIN &&
    existing.pharmacyId !== pharmacyId
  ) {
    throw new ForbiddenException('You can only delete your own pharmacy roles')
  }

  // block if any users still assigned
  const inUse = await prisma.placement.count({
    where: { roleId: existing.id, deletedAt: null },
  })
  if (inUse > 0) throw new ConflictException('Role is still assigned to active users')

  await prisma.$transaction(async (tx) => {
    const deleted = await tx.role.update({
      where: { id: existing.id },
      data: {
        deletedAt: new Date(),
        deletedById: userId,
      },
      select: { name: true },
    })
    await audit(tx, { action: 'roles.delete', entityType: 'role', entityUuid: uuid, entityLabel: deleted.name, pharmacyId: existing.pharmacyId ?? pharmacyId })
  })
}

export const setRolePermissions = async (
  uuid: string,
  data: SetRolePermissionsInput,
  pharmacyId: number | null,
  platformRole: PlatformRole | null,
  userId: number,
  actorPermissions: string[] = []
): Promise<RoleDetailResponse> => {
  const existing = await prisma.role.findFirst({
    where: { uuid, deletedAt: null },
    select: { id: true, pharmacyId: true, name: true },
  })

  if (!existing) throw new NotFoundException('Role not found')

  checkGlobalAccess(existing.pharmacyId, platformRole)

  if (
    platformRole !== PlatformRole.PLATFORM_ADMIN &&
    existing.pharmacyId !== pharmacyId
  ) {
    throw new ForbiddenException('You can only manage your own pharmacy role permissions')
  }

  // validate all permission uuids exist
  const permissions = await prisma.permission.findMany({
    where: {
      uuid: { in: data.permissionUuids },
    },
    select: { id: true, uuid: true, module: true, action: true },
  })

  if (permissions.length !== data.permissionUuids.length) {
    throw new BadRequestException('One or more permissions not found')
  }

  // No privilege escalation: below platform admin, a caller may only ADD permissions
  // they hold themselves. Permissions already on the role may stay or be removed.
  if (platformRole !== PlatformRole.PLATFORM_ADMIN) {
    const held = new Set(actorPermissions)
    const current = await prisma.rolePermission.findMany({
      where: { roleId: existing.id },
      select: { permissionId: true },
    })
    const currentIds = new Set(current.map((c) => c.permissionId))
    const added = permissions.filter((p) => !currentIds.has(p.id))
    if (added.some((p) => !held.has(`${p.module}.${p.action}`))) {
      throw new ForbiddenException('CANNOT_GRANT_UNHELD_PERMISSION')
    }
  }

  // replace all — delete existing, insert new
  await prisma.$transaction(async (tx) => {
    const before = await tx.rolePermission.findMany({
      where: { roleId: existing.id },
      select: { permission: { select: { module: true, action: true } } },
    })
    const beforeKeys = new Set(before.map((b) => `${b.permission.module}.${b.permission.action}`))
    const afterKeys = new Set(permissions.map((p) => `${p.module}.${p.action}`))
    const added = [...afterKeys].filter((k) => !beforeKeys.has(k)).sort()
    const removed = [...beforeKeys].filter((k) => !afterKeys.has(k)).sort()
    if (added.length || removed.length) {
      await audit(tx, {
        action: 'roles.set_permissions',
        entityType: 'role',
        entityUuid: uuid,
        entityLabel: existing.name,
        pharmacyId: existing.pharmacyId ?? pharmacyId,
        metadata: { added, removed },
      })
    }
    await tx.rolePermission.deleteMany({ where: { roleId: existing.id } })

    if (permissions.length > 0) {
      await tx.rolePermission.createMany({
        data: permissions.map((p) => ({
          roleId: existing.id,
          permissionId: p.id,
          isEnabled: true,
          createdById: userId,
          updatedById: userId,
        })),
      })
    }

    await tx.role.update({
      where: { id: existing.id },
      data: { updatedById: userId },
    })
  })

  return getRoleByUuid(uuid, pharmacyId, platformRole)
}

export const getRolesDdl = async (
  pharmacyId: number | null,
  platformRole: PlatformRole | null,
  pharmacyUuid?: string
): Promise<RoleDdlItem[]> => {
  const isPlatformAdmin = platformRole === PlatformRole.PLATFORM_ADMIN

  // Roles assignable at one pharmacy: the global ones plus that pharmacy's own.
  // A platform admin picks the pharmacy (e.g. while onboarding a new one).
  let scopeId = pharmacyId
  if (isPlatformAdmin && pharmacyUuid) {
    const pharmacy = await prisma.pharmacy.findFirst({ where: { uuid: pharmacyUuid, deletedAt: null }, select: { id: true } })
    if (!pharmacy) throw new NotFoundException('Pharmacy not found')
    scopeId = pharmacy.id
  }
  const pharmacyFilter = scopeId ? { OR: [{ pharmacyId: null }, { pharmacyId: scopeId }] } : { pharmacyId: null }

  const roles = await prisma.role.findMany({
    where: {
      ...pharmacyFilter,
      status: 'ACTIVE',
      deletedAt: null,
      ...(!isPlatformAdmin && { NOT: { type: AppRole.OWNER } }),
    },
    select: { uuid: true, name: true, type: true, pharmacyId: true, requiresLicense: true },
    orderBy: [{ pharmacyId: 'asc' }, { name: 'asc' }],
  })

  return roles.map((r) => ({
    uuid: r.uuid,
    name: r.name,
    type: r.type,
    isGlobal: r.pharmacyId === null,
    requiresLicense: r.requiresLicense,
  }))
}