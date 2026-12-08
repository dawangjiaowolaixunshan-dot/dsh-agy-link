import '../helpers/client-render.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { publishStatusSnapshot } from '../../src/client/status.ts';

const nodeRequire = createRequire(import.meta.url);
const { JSDOM } = nodeRequire('jsdom') as { JSDOM: new (html?: string, options?: Record<string, unknown>) => any };

test('coordination: publishStatusSnapshot broadcasts single-authority auto-compact flag', () => {
  const prevWin = (globalThis as Record<string, unknown>).window;
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:4100/' });
  Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true, writable: true });
  try {
    publishStatusSnapshot({ autoCompactOverride: '60%' });
    assert.equal((globalThis.window as unknown as Record<string, unknown>).__dshAgyLinkAutoCompactManaged, true);

    publishStatusSnapshot({ autoCompactOverride: '' });
    assert.equal((globalThis.window as unknown as Record<string, unknown>).__dshAgyLinkAutoCompactManaged, false);
  } finally {
    Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true, writable: true });
    dom.window.close();
  }
});
