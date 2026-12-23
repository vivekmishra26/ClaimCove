/**
 * In-memory stand-in for webextension-polyfill, used by unit tests.
 * Aliased in vitest.config.ts so lib/storage.ts and lib/scheduler.ts run in
 * plain Node without a browser.
 */

type ChangeMap = Record<string, { oldValue?: unknown; newValue?: unknown }>;
type ChangeListener = (changes: ChangeMap, areaName: string) => void;

const store = new Map<string, unknown>();
const changedListeners = new Set<ChangeListener>();
const alarms = new Map<string, { name: string; when?: number; periodInMinutes?: number }>();

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function readKeys(keys?: string | string[] | Record<string, unknown> | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (keys === undefined || keys === null) {
    for (const [key, value] of store) out[key] = clone(value);
    return out;
  }
  if (typeof keys === 'string') {
    if (store.has(keys)) out[keys] = clone(store.get(keys));
    return out;
  }
  if (Array.isArray(keys)) {
    for (const key of keys) if (store.has(key)) out[key] = clone(store.get(key));
    return out;
  }
  for (const key of Object.keys(keys)) {
    out[key] = store.has(key) ? clone(store.get(key)) : clone(keys[key]);
  }
  return out;
}

export const browserMock = {
  storage: {
    local: {
      async get(keys?: string | string[] | Record<string, unknown> | null) {
        return readKeys(keys);
      },
      async set(items: Record<string, unknown>) {
        const changes: ChangeMap = {};
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: clone(store.get(key)), newValue: clone(value) };
          store.set(key, clone(value));
        }
        for (const listener of changedListeners) listener(changes, 'local');
      },
      async remove(keys: string | string[]) {
        const list = Array.isArray(keys) ? keys : [keys];
        const changes: ChangeMap = {};
        for (const key of list) {
          if (store.has(key)) {
            changes[key] = { oldValue: clone(store.get(key)), newValue: undefined };
            store.delete(key);
          }
        }
        if (Object.keys(changes).length > 0) {
          for (const listener of changedListeners) listener(changes, 'local');
        }
      },
      async clear() {
        store.clear();
      },
    },
    onChanged: {
      addListener(listener: ChangeListener) {
        changedListeners.add(listener);
      },
      removeListener(listener: ChangeListener) {
        changedListeners.delete(listener);
      },
    },
  },
  alarms: {
    async create(name: string, info: { when?: number; periodInMinutes?: number }) {
      alarms.set(name, { name, ...info });
    },
    async clear(name: string) {
      return alarms.delete(name);
    },
    async get(name: string) {
      return alarms.get(name);
    },
    async getAll() {
      return Array.from(alarms.values());
    },
    onAlarm: {
      addListener() {},
      removeListener() {},
    },
  },
  runtime: {
    async getPlatformInfo() {
      return { os: 'linux', arch: 'x86-64' };
    },
  },
  tabs: {
    async query() {
      return [];
    },
    async create() {
      return {};
    },
    async get() {
      return {};
    },
    async remove() {},
    onUpdated: { addListener() {}, removeListener() {} },
    onRemoved: { addListener() {}, removeListener() {} },
  },
  permissions: {
    async contains() {
      return false;
    },
    async request() {
      return false;
    },
    async remove() {
      return false;
    },
  },
};

export function __resetBrowserMock(): void {
  store.clear();
  changedListeners.clear();
  alarms.clear();
}

export const __store = store;
export const __alarms = alarms;

export default browserMock;
