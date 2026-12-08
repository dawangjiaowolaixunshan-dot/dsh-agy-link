import test from 'node:test'
import assert from 'node:assert/strict'
import { selectSessionAccount } from '../../src/provider/account-selection.ts'
import type { ManagedAccount } from '../../src/common/pool-types.ts'
import { defaultConfig } from '../../src/common/types.ts'

function makeAccount(id: string): ManagedAccount {
  return {
    id,
    alias: id,
    dir: `/tmp/${id}`,
    enabled: true,
    createdAt: 1,
    cooldowns: {},
    quotas: {
      google: { remainingFraction: 0.9, resetTime: new Date(Date.now() + 3_600_000).toISOString(), updatedAt: Date.now() },
    },
  }
}

test('aux lease isolation: isAux=true uses read-only findAccount and never rotates global active account slot', async () => {
  const accA = makeAccount('acc_main')
  const accB = makeAccount('acc_aux')
  let findCalls = 0
  let selectCalls = 0
  let markActiveCalls = 0
  let setActiveCalls = 0

  const pool = {
    getAccounts: () => [accA, accB],
    getPoolData: () => ({
      version: 1 as const,
      mode: 'sequential' as const,
      defaultCooldownMs: 900_000,
      maxCooldownMs: 3_600_000,
      accounts: [accA, accB],
      activeAccountIds: { google: accA.id },
      lastActiveAccountId: accA.id,
      primaryAccountId: accA.id,
    }),
    findAccount: () => {
      findCalls++
      return accB
    },
    selectAccount: () => {
      selectCalls++
      return accB
    },
    markAccountActive: () => {
      markActiveCalls++
    },
    setActiveAccount: () => {
      setActiveCalls++
      return true
    },
    markCreditsAccountActive: () => {
      markActiveCalls++
    },
  }

  const res = await selectSessionAccount({
    deps: {
      pool: pool as never,
      store: { get: () => undefined, delete: () => {}, all: () => ({}) } as never,
    },
    cfg: defaultConfig(),
    model: 'gemini-4-neon',
    isAux: true,
    sessionKey: 'sess-main-1',
  })

  assert.equal(res.account?.id, accB.id)
  assert.equal(findCalls, 1, 'auxiliary task must prefer read-only findAccount')
  assert.equal(selectCalls, 0, 'auxiliary task must not call mutating selectAccount')
  assert.equal(markActiveCalls, 0, 'auxiliary task must not rotate global active account')
  assert.equal(setActiveCalls, 0, 'auxiliary task must not call setActiveAccount')
})

test('main session selection: isAux=false still updates active account normally', async () => {
  const accA = makeAccount('acc_main')
  let markActiveId = ''
  const pool = {
    getAccounts: () => [accA],
    getPoolData: () => ({
      version: 1 as const,
      mode: 'sequential' as const,
      defaultCooldownMs: 900_000,
      maxCooldownMs: 3_600_000,
      accounts: [accA],
      activeAccountIds: { google: accA.id },
      lastActiveAccountId: accA.id,
      primaryAccountId: accA.id,
    }),
    findAccount: () => accA,
    selectAccount: () => accA,
    markAccountActive: (id: string) => { markActiveId = id },
    setActiveAccount: () => true,
  }

  const res = await selectSessionAccount({
    deps: {
      pool: pool as never,
      store: { get: () => undefined, delete: () => {}, all: () => ({}) } as never,
    },
    cfg: defaultConfig(),
    model: 'gemini-4-neon',
    isAux: false,
    sessionKey: 'sess-main-2',
  })

  assert.equal(res.account?.id, accA.id)
  assert.equal(markActiveId, accA.id)
})
