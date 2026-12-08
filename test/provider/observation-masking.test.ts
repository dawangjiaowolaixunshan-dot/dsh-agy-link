import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Message } from '@deepseek-ai/dsh-llm'
import { buildDigest } from '../../src/provider/prompt-text.ts'
import { archiveStaleToolOutput, computeStaleTurnBoundary } from '../../src/provider/observation-masking.ts'

function userMsg(text: string): Message {
  return { role: 'user', content: text } as unknown as Message
}

function assistantMsg(text: string): Message {
  return { role: 'assistant', content: text } as unknown as Message
}

function toolMsg(text: string): Message {
  return { role: 'tool', content: text, toolCallId: 'tc-1' } as unknown as Message
}

test('observation-masking: archives >3-turn stale large tool output losslessly while keeping recent turns & user text verbatim', () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'agy-obs-mask-'))
  try {
    const hugeDiff = 'diff --git a/src/app.ts b/src/app.ts\n' + '+const line = 1;\n'.repeat(300)
    const recentLog = 'RECENT_TEST_OUTPUT_KEEP_INLINE\n' + 'ok line\n'.repeat(260)
    const messages: Message[] = [
      userMsg('CRITICAL_USER_REQUIREMENT_TURN_1'),
      toolMsg(hugeDiff),
      assistantMsg('Analyzed diff'),
      userMsg('Turn 2 check'),
      assistantMsg('Done 2'),
      userMsg('Turn 3 check'),
      assistantMsg('Done 3'),
      userMsg('Turn 4 latest'),
      toolMsg(recentLog),
      assistantMsg('Done 4'),
    ]

    const boundary = computeStaleTurnBoundary(messages, 0, (m) => (m as { role?: string }).role === 'tool', 3)
    assert.equal(boundary, 3, 'messages before Turn 2 (index 3) are stale (>3 user turns old)')

    const digest = buildDigest(messages, 0, 50_000, {
      maskStaleObservations: { enabled: true, cacheDir, recentTurns: 3, minChars: 1600 },
    })

    // User requirement from Turn 1 stays verbatim
    assert.ok(digest.includes('CRITICAL_USER_REQUIREMENT_TURN_1'))
    // Stale Turn 1 huge diff is masked to a compact SHA-256 pointer
    assert.match(digest, /\[tool output archived: \d+ lines \/ .* \| sha256:[a-f0-9]{16} \| file: /)
    assert.ok(!digest.includes('+const line = 1;\n+const line = 1;'), 'stale dump body must be masked out')
    // Recent Turn 4 tool output stays inline (not archived)
    assert.ok(digest.includes('RECENT_TEST_OUTPUT_KEEP_INLINE'))

    // Lossless read-back from disk matches original byte-for-byte
    const fileMatch = digest.match(/file: ([^\]]+\.txt)\]/)
    assert.ok(fileMatch?.[1], 'pointer must include archived file path')
    assert.equal(readFileSync(fileMatch[1], 'utf8'), hugeDiff)

    // Content-addressed dedup produces identical hash/path
    const again = archiveStaleToolOutput(hugeDiff, { cacheDir, minChars: 1600 })
    assert.equal(again?.filePath, fileMatch[1])
  } finally {
    rmSync(cacheDir, { recursive: true, force: true })
  }
})
