import { beforeAll, describe, expect, it } from 'vitest'
import { PharmacyFixture, as, createPharmacy } from './helpers'

interface Param {
  uuid: string
  key: string
  value: string
  dataType: string
}

describe('parameter values', () => {
  let f: PharmacyFixture

  beforeAll(async () => {
    f = await createPharmacy()
  })

  const find = async (scope: 'system' | 'business', key: string): Promise<Param> => {
    const token = scope === 'system' ? f.adminToken : f.owner
    const res = await as(token).get(`/api/${scope}-parameters?search=${key}`)
    return res.body.data.find((p: Param) => p.key === key)
  }

  it('sends the data type, so the client can offer the choices', async () => {
    expect((await find('business', 'CASHIER_SHIFT_ENABLED')).dataType).toBe('BOOLEAN')
    expect((await find('system', 'MAINTENANCE_MODE')).dataType).toBe('BOOLEAN')
  })

  it.each([
    ['MAINTENANCE_MODE', 'maybe'],
    ['DEFAULT_TIMEZONE', 'Asia/Jakrta'],
    ['DEFAULT_LANGUAGE', 'xx'],
    ['MAX_LOGIN_ATTEMPTS', 'five'],
  ])('rejects %s = %s', async (key, value) => {
    const param = await find('system', key)
    const res = await as(f.adminToken).put(`/api/system-parameters/${param.uuid}`, { value })
    expect(res.status).toBe(400)
    expect((await find('system', key)).value).toBe(param.value)
  })

  it('accepts a valid choice', async () => {
    const param = await find('system', 'DEFAULT_TIMEZONE')
    const res = await as(f.adminToken).put(`/api/system-parameters/${param.uuid}`, { value: param.value })
    expect(res.status).toBe(200)
  })
})
