import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultConfig } from '../../src/common/types.ts'
import { buildPromptPlan } from '../../src/provider/prompt.ts'
import type { Message } from '@deepseek-ai/dsh-llm'

test('ptc-routing: host-only scope with run_code injects PTC batching guidance and filters basic tools', async () => {
  const cfg = { ...defaultConfig(), mcpBridge: true, mcpBridgeScope: 'host-only' as const, forwardSystemPrompt: false }
  const plan = await buildPromptPlan({
    bridgeServer: 'dsh-host',
    options: {
      provider: 'antigravity',
      model: 'gemini-4-neon',
      messages: [{ role: 'user', content: 'audit all i18n keys' } as unknown as Message],
      tools: [
        { name: 'read', description: 'read file', parameters: {} },
        { name: 'bash', description: 'shell', parameters: {} },
        { name: 'run_code', description: 'PTC script runner', parameters: {} },
      ],
    } as never,
    cfg,
    ctx: {
      cfg,
      bin: '/usr/bin/agy',
      purpose: 'chat',
      isAux: false,
      isReview: false,
      isTitle: false,
      isCompaction: false,
      isCustomAux: false,
      isTranslateSession: false,
      translateSession: null,
      sessionKey: 'sess-ptc-1',
      isImage: false,
      workspaceRoot: '/tmp/ws',
      neutralAuxWorkspace: false,
    } as never,
    policy: {
      aux: false,
      pinLowEffort: false,
      mirrorTools: true,
      persistBinding: () => true,
    },
    account: undefined,
    model: 'gemini-4-neon',
    activeModel: 'gemini-4-neon',
    deps: {
      store: { get: () => undefined, delete: () => {}, all: () => ({}) } as never,
      deliverContext: async () => '',
    } as never,
  }, true)

  assert.match(plan.prompt, /PTC mode \(run_code\) is active/)
  assert.doesNotMatch(plan.prompt, /For read, bash/)
})
