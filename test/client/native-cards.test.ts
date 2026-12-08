import '../helpers/client-render.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  COMPACTION_EVENT_TYPE,
  COMPACTION_NODE_KIND,
  CompactionNodeCard,
  EMBED_EVENT_TYPE,
  EMBED_NODE_KIND,
  EmbedNodeCard,
  compactionNodeDefinition,
  embedNodeDefinition,
} from '../../src/client/native-cards.ts'

test('native-cards: compactionNodeDefinition & embedNodeDefinition match plugin events and build visible nodes', () => {
  const compDef = compactionNodeDefinition() as {
    match: (ev: unknown) => unknown
    start: (ctx: unknown, m: unknown) => Record<string, unknown>
    buildViewNode: (ctx: unknown) => Record<string, unknown> | null
  }
  assert.ok(compDef.match({ type: COMPACTION_EVENT_TYPE, seq: 12 }))
  assert.equal(compDef.match({ type: 'other', seq: 1 }), null)
  const compState = compDef.start({}, { event: { seq: 12, data: { beforeTokens: 120000, afterTokens: 32000, summary: 'Kept key decisions.' } } })
  const compNode = compDef.buildViewNode({ key: 'k1', id: '12', state: compState })
  assert.equal(compNode?.kind, COMPACTION_NODE_KIND)
  assert.equal(compNode?.anchorSeq, 12)

  const embedDef = embedNodeDefinition() as {
    match: (ev: unknown) => unknown
    start: (ctx: unknown, m: unknown) => Record<string, unknown>
    buildViewNode: (ctx: unknown) => Record<string, unknown> | null
  }
  assert.ok(embedDef.match({ type: EMBED_EVENT_TYPE, seq: 25 }))
  const embedState = embedDef.start({}, { event: { seq: 25, data: { path: '/tmp/demo.html', title: 'Demo App', height: 520 } } })
  const embedNode = embedDef.buildViewNode({ key: 'k2', id: '25', state: embedState })
  assert.equal(embedNode?.kind, EMBED_NODE_KIND)
  assert.equal((embedNode?.data as Record<string, unknown>)?.height, 520)
})

test('native-cards: EmbedNodeCard renders deterministic first-frame height and native marker', () => {
  const el = EmbedNodeCard({
    node: { data: { path: '/tmp/app.html', title: 'Widget', height: 500 } },
  }) as { props?: Record<string, unknown>; children?: unknown[] } | null
  assert.ok(el)
  assert.equal(el?.props?.['data-agy-native-card'], 'true')
  const json = JSON.stringify(el)
  assert.match(json, /500px/)
  assert.match(json, /\/plugins\/agy-link\/embed\?path=%2Ftmp%2Fapp\.html/)
  assert.equal(typeof CompactionNodeCard, 'function')
})
