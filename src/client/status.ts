// Shared status snapshot + ONE module-level fetch loop for every mounted
// consumer (settings panel, header badge, modal). Per-component 3s loops used
// to stack (three full payload fetches per interval with the modal open), had
// no overlap guard, and let a slow stale response overwrite a newer one.

import type { AccountPoolData } from '../common/pool-types.ts';
import type { AuthMode, GeminiKeyPoolView, PoolFallbackOrder, PoolSelectionPolicy } from '../common/routing-types.ts';
import type { WarmupStatusSnapshot } from '../common/warmup-types.ts';
import { base, win, timedSignal, STATUS_TIMEOUT_MS } from './api.ts';
import { applyPushedToolSeats, setToolSeatsStreamActive } from './orchestration/seats.ts';
import type { ToolSeatEntry } from './orchestration/types.ts';
import { useEffect, useRef, useState } from './react.ts';
import { isScrollActive, onScrollIdle } from './scroll-guard.ts';
import { setBuiltInMediaPreviewOnly } from './images/media.ts';

/** One model row, shared by the picker, the visibility chips and the dropdowns. */
export interface CatalogModelView {
	id: string;
	name: string;
	/** Effort ids this model accepts (empty = fixed-thinking, no --effort). */
	efforts?: readonly string[];
}

export interface StatusPayload {
	bin?: string | null;
	version?: string | null;
	dormantReason?: string | null;
	enabled?: boolean;
	authMode?: AuthMode;
	poolFallbackOrder?: PoolFallbackOrder;
	poolSelectionPolicy?: PoolSelectionPolicy;
	credentialOrder?: readonly string[];
	useG1Credits?: boolean;
	autoCompactOverride?: string;
	geminiBaseUrl?: string;
	geminiApiKey?: { configured: boolean; masked: string; baseUrl: string };
	geminiKeyPool?: GeminiKeyPoolView;
	permissionMode?: string;
	sandbox?: boolean;
	agent?: string;
	agySettings?: string;
	transport?: 'cli' | 'acp';
	acpStatus?: {
		activeProcesses: number
		sessions: number
		keys: readonly string[]
		/** Processes still finishing background work for a switched-away account. */
		drainingProcesses?: number
		drainingKeys?: readonly string[]
		/** `agy acp` children of this host the pool no longer tracks. */
		strayProcesses?: number
		strayPids?: readonly number[]
		/** Total strays killed since the pool started. */
		reapedStrays?: number
		/** Times another agy rewrote the machine-wide credential slot under us. */
		slotOverwriteDetectedCount?: number
		lastSlotRecoveryAt?: number | null
	} | null;
	backgroundWakeup?: boolean;
	mcpBridge?: boolean;
	mcpBridgeScope?: 'all' | 'host-only';
	mcpSchemaDoctor?: boolean;
	bridgeDiagnostic?: import('../common/bridge-tools.ts').BridgeDiagnostic | null;
	imageTool?: boolean;
	syncAccountCustomizations?: boolean;
	workspaceRoot?: string;
	addDirs?: readonly string[];
	defaultModel?: string;
	defaultEffort?: string;
	orchestratorPlannerModel?: string;
	orchestratorPlannerEffort?: string;
	orchestratorExecutorModel?: string;
	orchestratorExecutorEffort?: string;
	auth?: {
		phase: string;
		accountId?: string;
		url?: string;
		qrDataUrl?: string;
		startedAt?: number;
		expiresAt?: number;
		message?: string;
	};
	pool?: AccountPoolData;
	/** Account ids with a quota refresh in flight on the host (real progress). */
	quotaRefreshing?: readonly string[];
	/** True only while a full-pool quota refresh sweep is running on the host. */
	quotaRefreshAll?: boolean;
	/** Live + last-run warmup state exposed by the host WarmupService. */
	warmupState?: WarmupStatusSnapshot | null;
	poolAuth?: {
		phase: 'idle' | 'waiting' | 'exchanging' | 'done' | 'failed';
		stagingId?: string;
		alias?: string;
		url?: string;
		mode?: 'auto' | 'manual';
		browserOpened?: boolean;
		code?: string;
	};
	catalog?: { source: string; count: number; lastError: string | null };
	/**
	 * Every model the settings panel can offer a tick for.
	 *
	 * NOT filtered by `selectedModels`/`hiddenModels`: unticking must stay
	 * reversible, so the full universe ships with the current selection
	 * alongside it. Includes models only the account's quota snapshot knows
	 * about (hosts without the agy CLI have no discovered catalog, issue #131).
	 */
	catalogModels?: ReadonlyArray<CatalogModelView>;
	/** Per-account discovered catalog models, keyed by account id. */
	accountModels?: Readonly<Record<string, ReadonlyArray<CatalogModelView>>>;
	hiddenModels?: readonly string[];
	/** Model ids ticked in the settings panel; empty means "show everything". */
	selectedModels?: readonly string[];
	autoWarmup?: boolean;
	warmupModels?: readonly string[];
	warmupWindows?: 'weekly' | '5h' | 'both';
	warmupMaxProbesPerRun?: number;
	autoTranslate?: boolean;
	translateDisplay?: 'card' | 'replace';
	translateModel?: string;
	translateEffort?: string;
	showHeaderBadge?: boolean;
	showTranslateAction?: boolean;
	showOrchestration?: boolean;
	nativeSubagents?: boolean;
	builtInMediaPreviewOnly?: boolean;
	poolWideCatalog?: boolean;
	imageModel?: string;
	imageEffort?: string;
	imageOutputDir?: string;
	btwEnabled?: boolean;
	slashCommandsEnabled?: boolean;
	tslEnabled?: boolean;
	btwModel?: string;
	btwEffort?: string;
	bindings?: number;
	/**
	 * Host summary of the most recent run. Diagnostic only: no client surface
	 * reads it today, and its shape is the host's (`processOk`/`processCode`),
	 * not a boolean `ok`/`code` pair.
	 */
	lastRun?: {
		processOk: boolean
		processCode: string
		durationMs: number
		model: string
		toolErrors: readonly string[]
	} | null;
}

const STATUS_CACHE_KEY = 'dsh_agy_status_cache';

function loadInitialStatusCache(): StatusPayload | null {
	try {
		const raw = win.localStorage?.getItem(STATUS_CACHE_KEY);
		if (raw) {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === 'object') return parsed as StatusPayload;
		}
	} catch {
		// Ignore storage quota / parsing errors
	}
	return null;
}

// Module-level cache for instant remount rendering (preloaded from localStorage for zero-flicker startup)
let statusCache: StatusPayload | null = loadInitialStatusCache();
setBuiltInMediaPreviewOnly(statusCache?.builtInMediaPreviewOnly === true);
let lastEtag: string | null = null;
let lastPublishedEtag: string | null = null;
let lastPublishedJson: string | null = null;
let pendingPersistHandle: { kind: 'idle' | 'timer'; id: number } | null = null;
let pendingPersistJson: string | null = null;
let inFlightStatus: Promise<{ kind: 'ok'; data: StatusPayload; etag: string | null } | { kind: 'not-modified' } | { kind: 'error' }> | null = null;

function safeStringify(st: StatusPayload | null): string | null {
	if (st === null) return null;
	try {
		return JSON.stringify(st);
	} catch {
		return null;
	}
}

/**
 * Strip diagnostic-only volatile fields (`cacheStats`, `lastRun`) that no
 * client UI reads so background turns do not re-render mounted consoles.
 */
function comparableStatusJson(st: StatusPayload | null): string | null {
	if (st === null) return null;
	const rec = st as Record<string, unknown>;
	if (!('cacheStats' in rec) && !('lastRun' in rec)) return safeStringify(st);
	const { cacheStats: _c, lastRun: _l, ...uiRelevant } = rec;
	return safeStringify(uiRelevant as StatusPayload);
}

function cancelPendingPersist(): void {
	if (pendingPersistHandle === null) return;
	const cancelIdle = (win as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
	if (pendingPersistHandle.kind === 'idle' && typeof cancelIdle === 'function') {
		cancelIdle(pendingPersistHandle.id);
	} else {
		clearTimeout(pendingPersistHandle.id);
	}
	pendingPersistHandle = null;
}

function schedulePersistStatus(json: string): void {
	if (!win.localStorage) return;
	pendingPersistJson = json;
	if (pendingPersistHandle !== null) return;
	const flush = () => {
		pendingPersistHandle = null;
		const payload = pendingPersistJson;
		pendingPersistJson = null;
		if (payload === null) return;
		try {
			win.localStorage?.setItem(STATUS_CACHE_KEY, payload);
		} catch {
			// Ignore storage quota / parsing errors
		}
	};
	const ric = (win as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
	if (typeof ric === 'function') {
		pendingPersistHandle = { kind: 'idle', id: ric(flush, { timeout: 1000 }) };
	} else {
		pendingPersistHandle = { kind: 'timer', id: setTimeout(flush, 0) as unknown as number };
	}
}

async function fetchStatusRaw(force: boolean): Promise<{ kind: 'ok'; data: StatusPayload; etag: string | null } | { kind: 'not-modified' } | { kind: 'error' }> {
	if (!force && inFlightStatus !== null) return inFlightStatus;
	const job = (async (): Promise<{ kind: 'ok'; data: StatusPayload; etag: string | null } | { kind: 'not-modified' } | { kind: 'error' }> => {
		try {
			const init: Record<string, unknown> = {};
			const signal = timedSignal(STATUS_TIMEOUT_MS);
			if (signal !== undefined) init.signal = signal;
			if (!force && lastEtag !== null) {
				init.headers = { 'If-None-Match': lastEtag };
			}
			const res = await win.fetch?.(base + '/plugins/agy-link/status', init) as {
				ok?: boolean;
				status?: number;
				headers?: { get?: (name: string) => string | null };
				json?: () => Promise<unknown>;
			} | undefined;
			if (!res) return { kind: 'error' };
			if (res.status === 304) return { kind: 'not-modified' };
			if (!res.ok) return { kind: 'error' };
			const etag = res.headers?.get?.('etag') ?? res.headers?.get?.('ETag') ?? null;
			if (typeof etag === 'string' && etag !== '') lastEtag = etag;
			const data = (await res.json?.()) as StatusPayload;
			return data && typeof data === 'object' ? { kind: 'ok', data, etag: typeof etag === 'string' && etag !== '' ? etag : null } : { kind: 'error' };
		} catch {
			return { kind: 'error' };
		}
	})().finally(() => {
		if (inFlightStatus === job) inFlightStatus = null;
	});
	inFlightStatus = job;
	return job;
}

const statusListeners = new Set<(s: StatusPayload) => void>();
let statusPollTimer: ReturnType<typeof setInterval> | null = null;
let statusPollInterval = 3000;
let statusFetchSeq = 0;
let visibilityCleanup: (() => void) | null = null;
let statusEventSource: { addEventListener(t: string, cb: (ev: { data?: string }) => void): void; onerror: (() => void) | null; close(): void } | null = null;
let statusSseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let statusSseBackoffMs = 4000;

function closeStatusStream(): void {
	if (statusSseReconnectTimer !== null) {
		clearTimeout(statusSseReconnectTimer);
		statusSseReconnectTimer = null;
	}
	if (statusEventSource !== null) {
		try { statusEventSource.close(); } catch { /* ignore */ }
		statusEventSource = null;
	}
	setToolSeatsStreamActive(false);
}

function stopPollTimerOnly(): void {
	if (statusPollTimer !== null) {
		clearInterval(statusPollTimer);
		statusPollTimer = null;
	}
}

function startFallbackPoll(intervalMs: number): void {
	if (statusPollTimer !== null) {
		if (statusPollInterval === intervalMs) return;
		stopPollTimerOnly();
	}
	statusPollInterval = intervalMs;
	statusPollTimer = setInterval(() => { void statusPollTick(false); }, intervalMs);
	(statusPollTimer as unknown as { unref?: () => void })?.unref?.();
}

function openMultiplexedStream(allowIdle = false): boolean {
	if (statusEventSource !== null) return true;
	if (!allowIdle && statusListeners.size === 0) return false;
	const doc = win.document as { hidden?: boolean } | undefined;
	if (doc?.hidden === true) return false;
	const EventSourceCtor = (globalThis as unknown as {
		EventSource?: new (url: string) => {
			addEventListener(t: string, cb: (ev: { data?: string }) => void): void;
			onerror: (() => void) | null;
			close(): void;
		};
	}).EventSource;
	if (typeof EventSourceCtor !== 'function') return false;
	try {
		const es = new EventSourceCtor(`${base}/plugins/agy-link/events`);
		es.addEventListener('status', (ev) => {
			statusSseBackoffMs = 4000;
			stopPollTimerOnly();
			setToolSeatsStreamActive(true);
			if (typeof ev.data !== 'string') return;
			try {
				const data = JSON.parse(ev.data) as StatusPayload;
				const nextJson = comparableStatusJson(data);
				if (lastPublishedJson !== null && nextJson !== null && nextJson === lastPublishedJson) return;
				publishStatus(data, null, nextJson);
			} catch {
				// ignore malformed SSE status frame
			}
		});
		es.addEventListener('tool-seats', (ev) => {
			if (typeof ev.data !== 'string') return;
			try {
				const msg = JSON.parse(ev.data) as { run?: string; seats?: Record<string, ToolSeatEntry> };
				if (typeof msg.run === 'string' && msg.seats) applyPushedToolSeats(msg.run, msg.seats);
			} catch {
				// ignore malformed SSE tool-seats frame
			}
		});
		es.onerror = () => {
			closeStatusStream();
			startFallbackPoll(statusListeners.size > 0 ? 5000 : 15000);
			if (statusSseReconnectTimer === null && (doc?.hidden !== true)) {
				const delay = statusSseBackoffMs;
				statusSseBackoffMs = Math.min(30_000, statusSseBackoffMs * 2);
				statusSseReconnectTimer = setTimeout(() => {
					statusSseReconnectTimer = null;
					if (statusListeners.size > 0 || statusPollTimer !== null) openMultiplexedStream();
				}, delay);
				(statusSseReconnectTimer as unknown as { unref?: () => void })?.unref?.();
			}
		};
		statusEventSource = es;
		setToolSeatsStreamActive(true);
		stopPollTimerOnly();
		return true;
	} catch {
		return false;
	}
}

function isStatusEqual(a: StatusPayload | null, b: StatusPayload | null): boolean {
	if (a === b) return true;
	if (a === null || b === null) return false;
	try {
		return JSON.stringify(a) === JSON.stringify(b);
	} catch {
		return false;
	}
}

/**
 * UI visibility switches are opt-out: a missing/undefined flag means the
 * affordance stays visible (older hosts, a not-yet-polled status, or a status
 * payload fetched before this version shipped). Only an explicit `false`
 * hides it.
 */
export function isUiVisible(
	status: StatusPayload | null | undefined,
	key: 'showHeaderBadge' | 'showTranslateAction' | 'showOrchestration' | 'nativeSubagents',
): boolean {
	return status?.[key] !== false
}

/** Subscribe a non-React consumer (a slot effect, a tab registry) to snapshot updates. */
export function subscribeStatusSnapshot(listener: (s: StatusPayload) => void): () => void {
	statusListeners.add(listener)
	return () => { statusListeners.delete(listener) }
}

/**
 * A poll that lands mid-scroll used to re-render the whole console (every panel,
 * every quota bar) while the compositor was already repainting a moving
 * scroller - a visible hitch or flash during the gesture. The snapshot is still
 * stored immediately (state stays truthful); only the LISTENER notification is
 * deferred until the scroll settles, then flushed once with the newest payload.
 */
let pendingPublish: StatusPayload | null = null;

function notifyListeners(st: StatusPayload): void {
	for (const fn of [...statusListeners]) {
		try { fn(st); } catch { /* a dead consumer must not kill the loop */ }
	}
}

function flushPendingPublish(): void {
	const pending = pendingPublish;
	pendingPublish = null;
	if (pending !== null) notifyListeners(pending);
}

/**
 * `onScrollIdle` keeps a Set, so re-registering the same callback is a no-op.
 * Binding on every deferred publish (instead of a module flag) keeps working
 * after a teardown cleared the listeners: the next publish re-subscribes, while
 * the steady state still holds exactly one listener.
 */
function bindSettleFlush(): void {
	onScrollIdle(flushPendingPublish);
}

/** Single writer for the shared status snapshot (poll loop, refresh, tests). */
function publishStatus(st: StatusPayload, etag: string | null = null, preSerializedComparable: string | null = null): void {
	const comparable = preSerializedComparable ?? comparableStatusJson(st);
	const persistable = comparable ?? safeStringify(st);
	statusCache = st;
	lastPublishedEtag = etag;
	lastPublishedJson = comparable;
	setBuiltInMediaPreviewOnly(st.builtInMediaPreviewOnly === true);
	// Publish single-authority auto-compact coordination flag so companion
	// workspace plugins (e.g. dsh-finder-reveal) defer when CLI override owns compaction.
	const managedCompact = typeof st.autoCompactOverride === 'string' && st.autoCompactOverride.trim() !== '';
	if (typeof window !== 'undefined') {
		(window as unknown as Record<string, unknown>).__dshAgyLinkAutoCompactManaged = managedCompact;
	}
	if (persistable !== null) {
		schedulePersistStatus(persistable);
	}
	if (isScrollActive()) {
		pendingPublish = st;
		bindSettleFlush();
		return;
	}
	notifyListeners(st);
}

/** Synchronous read of the latest shared status snapshot for DOM enhancers. */
export function getStatusSnapshot(): StatusPayload | null {
	return statusCache;
}

/** Publish an externally obtained snapshot to every mounted consumer. */
export function publishStatusSnapshot(st: StatusPayload): void {
	publishStatus(st, null, null)
}

async function statusPollTick(force = false): Promise<void> {
	// Skip background ticks when window/tab is hidden to avoid idle CPU/network.
	if (!force && (win.document as { hidden?: boolean } | undefined)?.hidden === true) return;
	const seq = ++statusFetchSeq;
	const res = await fetchStatusRaw(force);
	// A slow response from an older tick must never overwrite newer data.
	// 304 Not Modified, unchanged ETag, or equal JSON skips notification and re-renders.
	if (res.kind === 'ok' && seq === statusFetchSeq) {
		if (res.etag !== null && res.etag === lastPublishedEtag) return;
		const nextJson = comparableStatusJson(res.data);
		if (lastPublishedJson !== null && nextJson !== null) {
			if (nextJson === lastPublishedJson) {
				lastPublishedEtag = res.etag;
				return;
			}
		} else if (isStatusEqual(statusCache, res.data)) {
			lastPublishedEtag = res.etag;
			return;
		}
		publishStatus(res.data, res.etag, nextJson);
	}
}

function attachVisibilityWake(): void {
	if (visibilityCleanup !== null) return;
	const doc = win.document as { addEventListener?: (t: string, cb: () => void) => void; removeEventListener?: (t: string, cb: () => void) => void; hidden?: boolean } | undefined;
	const w = win as { addEventListener?: (t: string, cb: () => void) => void; removeEventListener?: (t: string, cb: () => void) => void };
	const onWake = () => {
		if (doc?.hidden === true) {
			closeStatusStream();
			return;
		}
		if (statusListeners.size > 0) {
			if (!openMultiplexedStream()) void statusPollTick(false);
		}
	};
	doc?.addEventListener?.('visibilitychange', onWake);
	w.addEventListener?.('focus', onWake);
	visibilityCleanup = () => {
		doc?.removeEventListener?.('visibilitychange', onWake);
		w.removeEventListener?.('focus', onWake);
	};
}

export function ensureStatusPolling(opts?: { preferStreamWhenIdle?: boolean }): void {
	attachVisibilityWake();
	if (openMultiplexedStream(opts?.preferStreamWhenIdle === true)) return;
	if (statusPollTimer !== null && statusPollInterval === 3000) return;
	void statusPollTick(false);
	startFallbackPoll(3000);
}

export function stopStatusPollingIfIdle(): void {
	if (statusListeners.size === 0) {
		if (statusEventSource !== null) {
			closeStatusStream();
			startFallbackPoll(15000);
		} else if (statusPollTimer !== null && statusPollInterval === 3000) {
			startFallbackPoll(15000);
		}
	}
}

/** Stop the shared poll loop and multiplexed SSE stream (plugin teardown / reload). */
export function disposeStatusPolling(): void {
	closeStatusStream();
	stopPollTimerOnly();
	statusSseBackoffMs = 4000;
	visibilityCleanup?.();
	visibilityCleanup = null;
	lastEtag = null;
	lastPublishedEtag = null;
	lastPublishedJson = null;
	cancelPendingPersist();
	pendingPersistJson = null;
	inFlightStatus = null;
	pendingPublish = null;
}

/**
 * Subscribe a component to the shared status poll. Returns the latest
 * snapshot plus a manual refresh that keeps the last good snapshot on a
 * transient failure (a failed refresh used to flip the whole panel back to
 * its loading state).
 */
export function useAgyStatus(): { status: StatusPayload | null; refresh: () => Promise<void> } {
	const [status, setStatus] = useState<StatusPayload | null>(statusCache);
	useEffect(() => {
		statusListeners.add(setStatus);
		ensureStatusPolling();
		return () => {
			statusListeners.delete(setStatus);
			stopStatusPollingIfIdle();
		};
	}, []);
	const refresh = (): Promise<void> => statusPollTick(true);
	return { status, refresh };
}

/**
 * Subscribe only to a derived slice of StatusPayload so per-message timeline
 * controls ignore unrelated quota/warmup ticks.
 */
export function useStatusSelector<T>(selector: (status: StatusPayload | null) => T): T {
	const [selected, setSelected] = useState<T>(() => selector(statusCache));
	const selectorRef = useRef(selector);
	selectorRef.current = selector;
	useEffect(() => {
		const listener = (next: StatusPayload): void => {
			const computed = selectorRef.current(next);
			setSelected((prev) => (Object.is(prev, computed) ? prev : computed));
		};
		statusListeners.add(listener);
		ensureStatusPolling();
		return () => {
			statusListeners.delete(listener);
			stopStatusPollingIfIdle();
		};
	}, []);
	return selected;
}
