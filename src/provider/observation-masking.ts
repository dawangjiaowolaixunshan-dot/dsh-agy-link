// Content-addressed Observation Masking for stale (>3 turns old) large tool outputs.
//
// In long engineering sessions, 60-70% of context bloat comes from superseded
// tool dumps (multi-thousand-line git diffs, test logs, directory listings).
// Before lossy compaction runs, archive stale large tool outputs to a bounded
// SHA-256 disk cache and replace them with a two-line lossless pointer so user
// decisions remain verbatim while models can still read any archived line back.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Message } from '@deepseek-ai/dsh-llm'

export const DEFAULT_OBS_CACHE_DIR = join(homedir(), '.dsh', 'agy-link', 'obs-cache')
export const DEFAULT_OBS_RECENT_TURNS = 3
export const DEFAULT_OBS_MIN_CHARS = 1600
const MAX_OBS_CACHE_FILES = 256

export interface ObservationMaskingOptions {
  enabled?: boolean
  cacheDir?: string
  recentTurns?: number
  minChars?: number
}

/**
 * Find the message index below which tool results are older than `recentTurns`
 * real user turns. Messages at or after the returned index stay unmasked.
 */
export function computeStaleTurnBoundary(
  messages: readonly Message[],
  fromIdx: number,
  isToolMsg: (m: Message) => boolean,
  recentTurns = DEFAULT_OBS_RECENT_TURNS,
): number {
  if (recentTurns <= 0) return messages.length
  let seenUserTurns = 0
  for (let i = messages.length - 1; i >= fromIdx; i--) {
    const m = messages[i]
    if (m !== undefined && m.role === 'user' && !isToolMsg(m)) {
      seenUserTurns += 1
      if (seenUserTurns >= recentTurns) return i
    }
  }
  return fromIdx
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function firstMeaningfulLine(text: string): string {
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line !== '') return line.length > 120 ? line.slice(0, 117) + '...' : line
  }
  return '(empty)'
}

function trimObsCache(cacheDir: string): void {
  try {
    const names = readdirSync(cacheDir).filter((n) => n.endsWith('.txt'))
    if (names.length <= MAX_OBS_CACHE_FILES) return
    const stats = names
      .map((name) => {
        const full = join(cacheDir, name)
        try {
          return { full, mtimeMs: statSync(full).mtimeMs }
        } catch {
          return null
        }
      })
      .filter((x): x is { full: string; mtimeMs: number } => x !== null)
      .sort((a, b) => a.mtimeMs - b.mtimeMs)
    const drop = stats.length - MAX_OBS_CACHE_FILES
    for (let i = 0; i < drop; i++) {
      try { rmSync(stats[i]!.full, { force: true }) } catch { /* ignore */ }
    }
  } catch {
    // best-effort eviction
  }
}

/**
 * Archive one stale large tool output by SHA-256 and return a compact 2-line
 * pointer, or `null` if the payload is below threshold or disk write fails.
 */
export function archiveStaleToolOutput(
  text: string,
  opts: ObservationMaskingOptions = {},
): { masked: string; hash: string; filePath: string } | null {
  const minChars = opts.minChars ?? DEFAULT_OBS_MIN_CHARS
  if (text.length < minChars) return null
  const cacheDir = opts.cacheDir ?? DEFAULT_OBS_CACHE_DIR
  const hash = createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
  const filePath = join(cacheDir, `${hash}.txt`)
  try {
    mkdirSync(cacheDir, { recursive: true })
    if (existsSync(filePath)) {
      try {
        const now = new Date()
        utimesSync(filePath, now, now)
      } catch { /* ignore */ }
    } else {
      writeFileSync(filePath, text, 'utf8')
      trimObsCache(cacheDir)
    }
  } catch {
    return null
  }
  const lineCount = text.split('\n').length
  const bytes = Buffer.byteLength(text, 'utf8')
  const preview = firstMeaningfulLine(text)
  const masked = `[tool output archived: ${lineCount} lines / ${formatSize(bytes)} | sha256:${hash} | file: ${filePath}]\nPreview: ${preview}`
  return { masked, hash, filePath }
}
