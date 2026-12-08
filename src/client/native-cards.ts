// Native conversation.chat.node slot renderers for Compaction & Embed cards.
//
// Rendering compaction cards and agent-embed frames directly through DSH's
// `conversation.chat.node` React slot mounts them synchronously on the first
// virtualizer pass with deterministic height, eliminating the 100ms post-mount
// DOM replacement height jump (scrollTop anchor compensation flicker).
import { calcTokenReduction, formatCompactionSummary, formatTokenCount } from '../common/compaction.ts'
import { translateOr } from './i18n-bridge.ts'
import { h, registerConversationDefinitions, win, type ClientContextLike } from './translate-context.ts'
import { useState } from './react.ts'
import { getOrigin } from './images/media.ts'

export const COMPACTION_NODE_KIND = 'agy-compaction'
export const COMPACTION_EVENT_TYPE = 'plugin:agy-link/compaction'
export const EMBED_NODE_KIND = 'agy-embed'
export const EMBED_EVENT_TYPE = 'plugin:agy-link/embed'

const NATIVE_CARDS_STYLE_ID = 'dsh-agy-link-native-cards-css-v1'

type ChatNodeContext = {
  key: string
  id: string
  state?: Record<string, unknown>
  start?: { location?: unknown }
}

function buildNode(context: ChatNodeContext, kind: string, data: Record<string, unknown>): Record<string, unknown> {
  const seq = typeof data.seq === 'number' ? data.seq : 0
  return {
    key: context.key,
    kind,
    id: context.id,
    target: 'chat',
    anchorSeq: seq,
    location: context.start?.location ?? { kind: 'unresolved' },
    visibility: 'visible',
    data,
  }
}

export function compactionNodeDefinition(): Record<string, unknown> {
  return {
    kind: COMPACTION_NODE_KIND,
    target: 'chat',
    match: (event: { type?: string; seq?: number } | null) =>
      event !== null && event.type === COMPACTION_EVENT_TYPE ? { id: String(event.seq ?? 0), role: 'start' } : null,
    start: (_context: unknown, match: { event?: { seq?: number; data?: unknown } }) => {
      const ev = match.event ?? {}
      const data = (ev.data ?? {}) as Record<string, unknown>
      return {
        seq: typeof ev.seq === 'number' ? ev.seq : 0,
        beforeTokens: typeof data.beforeTokens === 'number' ? data.beforeTokens : 0,
        afterTokens: typeof data.afterTokens === 'number' ? data.afterTokens : 0,
        summary: typeof data.summary === 'string' ? data.summary : '',
        reason: typeof data.reason === 'string' ? data.reason : '',
      }
    },
    update: (context: { state?: unknown }) => context.state,
    buildViewNode: (context: ChatNodeContext) => {
      const st = context.state
      if (st === undefined) return null
      return buildNode(context, COMPACTION_NODE_KIND, st)
    },
  }
}

export function embedNodeDefinition(): Record<string, unknown> {
  return {
    kind: EMBED_NODE_KIND,
    target: 'chat',
    match: (event: { type?: string; seq?: number } | null) =>
      event !== null && event.type === EMBED_EVENT_TYPE ? { id: String(event.seq ?? 0), role: 'start' } : null,
    start: (_context: unknown, match: { event?: { seq?: number; data?: unknown } }) => {
      const ev = match.event ?? {}
      const data = (ev.data ?? {}) as Record<string, unknown>
      return {
        seq: typeof ev.seq === 'number' ? ev.seq : 0,
        path: typeof data.path === 'string' ? data.path : '',
        title: typeof data.title === 'string' ? data.title : '',
        height: typeof data.height === 'number' && data.height >= 160 ? Math.min(data.height, 1200) : 420,
      }
    },
    update: (context: { state?: unknown }) => context.state,
    buildViewNode: (context: ChatNodeContext) => {
      const st = context.state
      if (st === undefined || typeof st.path !== 'string' || st.path.trim() === '') return null
      return buildNode(context, EMBED_NODE_KIND, st)
    },
  }
}

/** Native React compaction card — deterministic first-frame height, zero DOM-scanner flicker. */
export function CompactionNodeCard(props?: { node?: { data?: Record<string, unknown> } }): unknown {
  const data = props?.node?.data ?? {}
  const before = typeof data.beforeTokens === 'number' ? data.beforeTokens : 0
  const after = typeof data.afterTokens === 'number' ? data.afterTokens : 0
  const summary = typeof data.summary === 'string' ? data.summary.trim() : ''
  const [expanded, setExpanded] = useState(false)
  const reduction = before > 0 && after > 0 ? calcTokenReduction(before, after) : ''
  const metrics = before > 0 && after > 0
    ? formatCompactionSummary(before, after)
    : (after > 0 ? formatTokenCount(after) : '')
  const badge = translateOr('compaction.badge', 'Context compacted')

  return h(
    'div',
    { className: 'agy-native-compact-card', 'data-agy-native-card': 'true' },
    h(
      'div',
      { className: 'agy-native-card-head' },
      h('span', { className: 'agy-native-card-badge' }, badge),
      metrics ? h('span', { className: 'agy-native-card-metrics' }, reduction !== '' ? `${metrics} (${reduction})` : metrics) : null,
      summary !== ''
        ? h(
            'button',
            {
              type: 'button',
              className: 'agy-native-card-toggle',
              onClick: () => setExpanded((v) => !v),
            },
            expanded ? translateOr('tsl.collapse', 'Collapse') : translateOr('tsl.expand', 'Expand'),
          )
        : null,
    ),
    expanded && summary !== '' ? h('pre', { className: 'agy-native-compact-summary' }, summary) : null,
  )
}

/** Native React sandboxed embed card — reserves initial iframe height on mount. */
export function EmbedNodeCard(props?: { node?: { data?: Record<string, unknown> } }): unknown {
  const data = props?.node?.data ?? {}
  const rawPath = typeof data.path === 'string' ? data.path.trim() : ''
  if (rawPath === '') return null
  const title = (typeof data.title === 'string' && data.title.trim() !== '') ? data.title.trim() : rawPath.split('/').pop() || 'Interactive Preview'
  const height = typeof data.height === 'number' && data.height >= 160 ? Math.min(data.height, 1200) : 420
  const src = `${getOrigin()}/plugins/agy-link/embed?path=${encodeURIComponent(rawPath)}`

  return h(
    'div',
    { className: 'agy-native-embed-card', 'data-agy-native-card': 'true' },
    h(
      'div',
      { className: 'agy-native-card-head' },
      h('span', { className: 'agy-native-card-badge' }, title),
    ),
    h('iframe', {
      className: 'agy-embed-frame agy-native-embed-frame',
      src,
      title,
      sandbox: 'allow-scripts',
      style: { width: '100%', height: `${height}px`, border: '0', display: 'block' },
    }),
  )
}

const NATIVE_CARDS_CSS = `
.agy-native-compact-card, .agy-native-embed-card {
  margin: 8px 0;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));
  border-radius: var(--dsw-alias-radius-md, 8px);
  background: transparent;
  font-size: 13px;
}
.agy-native-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.agy-native-card-badge { font-weight: 600; font-size: 12px; }
.agy-native-card-metrics { font-size: 11px; opacity: 0.72; }
.agy-native-card-toggle {
  margin-left: auto;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.agy-native-compact-summary {
  margin: 8px 0 0;
  padding: 8px;
  font-size: 12px;
  white-space: pre-wrap;
  max-height: 280px;
  overflow: auto;
  border-radius: 6px;
  background: rgba(127, 127, 127, 0.08);
}
`

function ensureNativeCardStyles(): () => void {
  const doc = win.document as Document | undefined
  if (!doc || typeof doc.createElement !== 'function') return () => {}
  if (doc.getElementById(NATIVE_CARDS_STYLE_ID)) return () => {}
  const style = doc.createElement('style')
  style.id = NATIVE_CARDS_STYLE_ID
  style.textContent = NATIVE_CARDS_CSS
  ;(doc.head ?? doc.documentElement)?.appendChild(style)
  return () => style.remove()
}

export function installNativeChatNodes(ctx: ClientContextLike, localeNs: string): () => void {
  const disposers: Array<() => void> = [ensureNativeCardStyles()]
  disposers.push(registerConversationDefinitions(ctx, 'native-cards', () => [compactionNodeDefinition(), embedNodeDefinition()]))
  if (ctx.slots && typeof ctx.slots.inject === 'function' && typeof ctx.slots.register === 'function') {
    const d1 = ctx.slots.inject('conversation.chat.node', () =>
      ctx.slots!.register({ name: 'conversation.chat.node', key: COMPACTION_NODE_KIND, locale: localeNs }, CompactionNodeCard as never),
    )
    if (typeof d1 === 'function') disposers.push(d1)
    const d2 = ctx.slots.inject('conversation.chat.node', () =>
      ctx.slots!.register({ name: 'conversation.chat.node', key: EMBED_NODE_KIND, locale: localeNs }, EmbedNodeCard as never),
    )
    if (typeof d2 === 'function') disposers.push(d2)
  }
  return () => {
    for (let i = disposers.length - 1; i >= 0; i--) {
      try { disposers[i]!() } catch { /* ignore */ }
    }
  }
}
