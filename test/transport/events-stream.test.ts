import '../helpers/client-render.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { register as registerEvents } from '../../src/transport/http/routes/events.ts';
import { noteToolSeat, resetToolSeatsForTests } from '../../src/features/orchestration/tool-seats.ts';
import { disposeStatusPolling, ensureStatusPolling, getStatusSnapshot } from '../../src/client/status.ts';
import { resetToolSeatsClientForTests, toolSeatFor } from '../../src/client/orchestration/seats.ts';
import type { Route } from '../../src/transport/http/respond.ts';

test('events SSE: multiplexes status updates and live tool-seats frames with zero idle duplicate frames', () => {
  resetToolSeatsForTests();
  const routes: Route[] = [];
  let routingCb: (() => void) | null = null;
  let enabledFlag = true;
  const fakeServices = {
    getConfig: () => ({ enabled: enabledFlag, showOrchestration: true, hiddenModels: [], selectedModels: [] }),
    bin: () => '/usr/bin/agy',
    status: { version: '1.5.26', dormantReason: null },
    store: { all: () => ({}) },
    pool: { getPoolData: () => ({ accounts: [] }), getAccounts: () => [] },
    catalog: { get: () => ({ source: 'fallback', models: [] }) },
    quota: { refreshingAccounts: () => [], isRefreshingAll: () => false },
    warmup: { status: () => null },
    auth: { status: () => ({ authenticated: true }) },
    poolAuth: { status: () => ({ active: false }) },
    adapter: { effortUnsupportedModels: () => [], bridgeDiagnostic: null },
    acpPool: { status: () => null },
    backgroundWakeup: { status: () => null },
    translation: { pendingFor: () => 0, stats: () => ({}) },
    lastRun: null,
    routingBus: {
      subscribe: (cb: () => void) => {
        routingCb = cb;
        return () => { routingCb = null; };
      },
    },
  };

  const dispose = registerEvents((r) => routes.push(r), fakeServices as never);
  assert.equal(routes.length, 1);
  assert.equal(routes[0]!.path, '/plugins/agy-link/events');

  const chunks: string[] = [];
  const req = new EventEmitter();
  const res = Object.assign(new EventEmitter(), {
    writeHead: () => {},
    write: (c: string) => { chunks.push(c); return true; },
    end: () => {},
  });

  routes[0]!.handler(Object.assign(req, { method: 'GET', url: '/plugins/agy-link/events' }), res);
  assert.equal(chunks.length, 1, 'initial snapshot pushed immediately');
  assert.match(chunks[0]!, /event: status/);

  // Routing notify with unchanged payload emits zero duplicate frames
  const fireRouting = (): void => { (routingCb as (() => void) | null)?.(); };
  fireRouting();
  assert.equal(chunks.length, 1, 'unchanged status must not emit redundant frame');

  // Actual status change pushes a single delta frame
  enabledFlag = false;
  fireRouting();
  assert.equal(chunks.length, 2);
  assert.match(chunks[1]!, /event: status/);

  // Live tool-seat note pushes immediately over the same SSE channel
  noteToolSeat('run-42', 7, 'bash', 'gemini-4-carbon');
  assert.equal(chunks.length, 3);
  assert.match(chunks[2]!, /event: tool-seats/);
  assert.match(chunks[2]!, /run-42/);

  dispose();
  resetToolSeatsForTests();
});

test('status client: uses EventSource multiplexed stream with zero HTTP polls and feeds tool-seats directly', () => {
  disposeStatusPolling();
  resetToolSeatsClientForTests();
  const prevEs = (globalThis as Record<string, unknown>).EventSource;
  const prevFetch = globalThis.fetch;
  let fetchCalls = 0;
  const listeners = new Map<string, (ev: { data?: string }) => void>();
  let openedUrl = '';
  let closed = false;

  class MockEventSource {
    onerror: (() => void) | null = null;
    constructor(url: string) { openedUrl = url; }
    addEventListener(type: string, cb: (ev: { data?: string }) => void) { listeners.set(type, cb); }
    close() { closed = true; }
  }

  Object.defineProperty(globalThis, 'EventSource', { value: MockEventSource, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'fetch', {
    value: async () => { fetchCalls++; return { ok: true, status: 200, json: async () => ({}) }; },
    configurable: true,
    writable: true,
  });

  try {
    ensureStatusPolling({ preferStreamWhenIdle: true });
    assert.match(openedUrl, /\/plugins\/agy-link\/events$/);
    assert.equal(fetchCalls, 0, 'multiplexed SSE must skip HTTP /status polling');

    listeners.get('status')?.({ data: JSON.stringify({ enabled: true, defaultModel: 'gemini-4-neon' }) });
    assert.equal(getStatusSnapshot()?.defaultModel, 'gemini-4-neon');

    listeners.get('tool-seats')?.({
      data: JSON.stringify({
        run: 'run-sse',
        seats: { '3': { seat: 'planner', model: 'gemini-4-carbon', tool: 'read', at: 1 } },
      }),
    });
    const seat = toolSeatFor('run-sse', 3);
    assert.equal(seat?.seat, 'planner');
    assert.equal(fetchCalls, 0, 'pushed tool seats must satisfy toolSeatFor with zero HTTP requests');
  } finally {
    disposeStatusPolling();
    assert.equal(closed, true);
    resetToolSeatsClientForTests();
    Object.defineProperty(globalThis, 'EventSource', { value: prevEs, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'fetch', { value: prevFetch, configurable: true, writable: true });
  }
});
