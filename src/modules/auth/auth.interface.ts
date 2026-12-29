import { MedicineNameFormat, NameCase, PatientCareMode } from '@constants/defaultCatalog'
import { Request } from 'express'
import { MoneySettings } from '@utils/moneySettings'
import { PlatformRole, AppRole } from '@prisma/client'
import { PharmacyItem } from '@interfaces/pharmacy.interface'

// ── Param/Body Types ──────────────────────────────────

export interface LoginBody {
  email: string
  password: string
}

export interface SelectPharmacyBody {
  pharmacyUuid: string
}

// ── Typed Request Aliases ─────────────────────────────

export type LoginRequest = Request<
  {},
  {},
  LoginBody,
  {}
>

export type SelectPharmacyRequest = Request<
  {},
  {},
  SelectPharmacyBody,
  {}
>

export type RefreshRequest = Request<
  {}, {}, {}, {}
>

export type LogoutRequest = Request<
  {}, {}, {}, {}
>

export type MeRequest = Request<
  {}, {}, {}, {}
>

// ── Internal Types ────────────────────────────────────

export interface JwtPayload {
  id: number
  uuid: string
  platformRole: PlatformRole | null
  pharmacyId: number | null
  pharmacyUuid: string | null
  permissions: string[]
}

export interface LoginResult {
  accessToken: string
  refreshToken: string
  user: LoginUserData
  currentPharmacy: null
}

export interface LoginUserData {
  uuid: string
  name: string
  email: string
  platformRole: PlatformRole | null
  mustChangePassword: boolean
  accessiblePharmacies: PharmacyItem[]
}

// ── Response Types ────────────────────────────────────

export type PermissionMap = Record<string, Record<string, boolean>>

export interface PharmacyRoleItem {
  uuid: string
  name: string
  type: AppRole
}

export interface CurrentPharmacyData {
  uuid: string
  name: string
  role: PharmacyRoleItem | null
  permissions: PermissionMap
  /** Display preference for names (business parameter NAME_DISPLAY_CASE). */
  nameCase: NameCase
  /** How structured medicine names are put together (MEDICINE_NAME_FORMAT). */
  medicineNameFormat: MedicineNameFormat
  /** Patient services this pharmacy offers (PATIENT_CARE_MODE; always CLINIC unless category APOTEK). */
  patientCareMode: PatientCareMode
  /** Days ahead a batch counts as expiring soon (EXPIRY_ALERT_DAYS). */
  expiryAlertDays: number
  /** How money is shown (CURRENCY_*) and how far a payment may miss the bill (PAYMENT_ROUNDING_LIMIT). */
  money: MoneySettings
}

export interface LoginResponse {
  accessToken: string
  user: LoginUserData
  currentPharmacy: CurrentPharmacyData | null
}

export interface SelectPharmacyResponse {
  accessToken: string
  user: LoginUserData
  currentPharmacy: CurrentPharmacyData
}

export interface RefreshTokenResponse {
  accessToken: string
}

export interface MeResponse {
  user: LoginUserData
  currentPharmacy: CurrentPharmacyData | null
}
