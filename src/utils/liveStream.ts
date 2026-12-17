import { SignalsSnapshotPayload } from '../types/market';
import { getCachedIdToken, refreshIdToken } from '../lib/firebase';
import { getStoredPassword } from './auth';

export type SseConnectionStatus = 'connecting' | 'live' | 'error' | 'idle';

type EventCallback = (payload: any) => void;
type StatusCallback = (status: SseConnectionStatus) => void;

const TRACKED_EVENTS = [
  'signals_snapshot',
  'signals_updated',
  'sales_updated',
  'validation_updated',
  'audit_updated',
  'pipeline_updated',
  'opportunities_updated',
  'usage_updated',
  'workspace_updated',
] as const;

let eventSource: EventSource | null = null;
let currentStatus: SseConnectionStatus = 'idle';
let lastSignalsSnapshot: SignalsSnapshotPayload | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let manuallyStopped = false;

const eventListeners = new Map<string, Set<EventCallback>>();
const statusListeners = new Set<StatusCallback>();
const attachedEventTargets = new Map<string, EventListener>();

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function detachCurrentEventSource() {
  if (!eventSource) return;
  for (const [evtName, handler] of attachedEventTargets.entries()) {
    eventSource.removeEventListener(evtName, handler);
  }
  attachedEventTargets.clear();
  eventSource.onopen = null;
  eventSource.onerror = null;
  eventSource.close();
  eventSource = null;
}

function scheduleReconnect() {
  if (manuallyStopped || reconnectTimer) return;
  const delayMs = Math.min(30000, 2000 * Math.pow(2, reconnectAttempt));
  reconnectAttempt = Math.min(reconnectAttempt + 1, 4);
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (manuallyStopped || eventSource) return;
    try {
      const freshToken = await refreshIdToken();
      if (!manuallyStopped && !eventSource) {
        startLiveStream(freshToken || undefined);
      }
    } catch {
      if (!manuallyStopped) {
        scheduleReconnect();
      }
    }
  }, delayMs);
}

function setSseStatus(status: SseConnectionStatus) {
  currentStatus = status;
  for (const cb of statusListeners) {
    try {
      cb(status);
    } catch {
      // ignore listener errors
    }
  }
}

function dispatchLiveEvent(eventName: string, data: any) {
  if (eventName === 'signals_snapshot' || eventName === 'signals_updated') {
    lastSignalsSnapshot = data as SignalsSnapshotPayload;
  }
  const listeners = eventListeners.get(eventName);
  if (!listeners) return;
  for (const cb of listeners) {
    try {
      cb(data);
    } catch {
      // ignore listener errors
    }
  }
}

export function startLiveStream(idTokenOverride?: string): void {
  if (typeof window === 'undefined' || eventSource) return;
  manuallyStopped = false;
  clearReconnectTimer();

  const idToken = idTokenOverride || getCachedIdToken();
  if (!idToken) {
    refreshIdToken()
      .then((fresh) => {
        if (fresh && !eventSource && !manuallyStopped) {
          startLiveStream(fresh);
        }
      })
      .catch(() => {});
    return;
  }

  const params = new URLSearchParams();
  params.set('idToken', idToken);

  const appPasswordToken = getStoredPassword();
  if (appPasswordToken) {
    params.set('token', appPasswordToken);
  }

  const streamUrl = `/api/signals/stream?${params.toString()}`;

  setSseStatus('connecting');
  const es = new EventSource(streamUrl);
  eventSource = es;

  es.onopen = () => {
    reconnectAttempt = 0;
    setSseStatus('live');
  };

  es.onerror = () => {
    setSseStatus('error');
    detachCurrentEventSource();
    scheduleReconnect();
  };

  attachedEventTargets.clear();
  for (const evtName of TRACKED_EVENTS) {
    const handler: EventListener = (evt: Event) => {
      try {
        const msg = evt as MessageEvent;
        const parsed = JSON.parse(msg.data);
        reconnectAttempt = 0;
        setSseStatus('live');
        dispatchLiveEvent(evtName, parsed);
      } catch {
        // Ignore malformed SSE payload
      }
    };
    attachedEventTargets.set(evtName, handler);
    es.addEventListener(evtName, handler);
  }
}

export function stopLiveStream(): void {
  manuallyStopped = true;
  clearReconnectTimer();
  reconnectAttempt = 0;
  detachCurrentEventSource();
  setSseStatus('idle');
}

export function restartLiveStream(idTokenOverride?: string): void {
  stopLiveStream();
  manuallyStopped = false;
  startLiveStream(idTokenOverride);
}

export function subscribeLiveEvent<T = any>(
  eventName: (typeof TRACKED_EVENTS)[number] | string,
  callback: (payload: T) => void
): () => void {
  let set = eventListeners.get(eventName);
  if (!set) {
    set = new Set<EventCallback>();
    eventListeners.set(eventName, set);
  }
  set.add(callback as EventCallback);

  // Immediately replay cached signals snapshot if subscribing to signals_snapshot
  if (eventName === 'signals_snapshot' && lastSignalsSnapshot) {
    try {
      callback(lastSignalsSnapshot as unknown as T);
    } catch {
      // ignore
    }
  }

  return () => {
    set?.delete(callback as EventCallback);
  };
}

export function subscribeSseStatus(callback: StatusCallback): () => void {
  statusListeners.add(callback);
  callback(currentStatus);
  return () => {
    statusListeners.delete(callback);
  };
}

export function getLastSignalsSnapshot(): SignalsSnapshotPayload | null {
  return lastSignalsSnapshot;
}

export function getCurrentSseStatus(): SseConnectionStatus {
  return currentStatus;
}
