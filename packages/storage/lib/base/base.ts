import type { BaseStorage, StorageConfig, ValueOrUpdate } from './types.js';
import { SessionAccessLevelEnum, StorageEnum } from './enums.js';

/**
 * Firefox MV2 binds `chrome.*` to callback-only stubs while `browser.*` exposes the
 * Promise-returning WebExtensions APIs that MV3 code (`await chrome.storage.local.get(...)`,
 * `chrome.tabs.sendMessage(...).catch(...)`, `chrome.alarms.get(...).then(...)`) expects.
 * Bridging missing Promise returns from `globalThis.browser` onto `globalThis.chrome` keeps
 * every extension context (background, content script, options) working in both Firefox MV2 and MV3.
 */
function installFirefoxChromePromiseBridge(): void {
  const g = globalThis as Record<string, any>;
  const b = g.browser;
  const c = g.chrome;
  if (!b || !c || b === c) return;

  const wrapNamespace = (cNs: Record<string, any> | undefined, bNs: Record<string, any> | undefined, depth = 0) => {
    if (!cNs || !bNs || typeof cNs !== 'object' || typeof bNs !== 'object' || depth > 2) return;
    for (const key of Object.keys(bNs)) {
      if (key === 'onMessage' || key.startsWith('on')) continue;
      try {
        const bVal = bNs[key];
        const cVal = cNs[key];
        if (typeof bVal === 'function' && typeof cVal === 'function') {
          if ((cVal as any).__ffPromiseBridged) continue;
          const wrapped = function (this: unknown, ...args: unknown[]) {
            // If a callback function is passed as the last argument, use the original callback-style chrome.* API
            if (args.length > 0 && typeof args[args.length - 1] === 'function') {
              return cVal.apply(cNs, args);
            }
            // Otherwise delegate to the Promise-returning browser.* API
            return bVal.apply(bNs, args);
          };
          (wrapped as any).__ffPromiseBridged = true;
          cNs[key] = wrapped;
        } else if (bVal && typeof bVal === 'object' && cVal && typeof cVal === 'object') {
          wrapNamespace(cVal, bVal, depth + 1);
        }
      } catch {
        // Ignore read-only properties
      }
    }
  };

  for (const ns of ['storage', 'tabs', 'alarms', 'permissions', 'windows', 'commands', 'management', 'scripting', 'runtime']) {
    if (c[ns] && b[ns]) {
      wrapNamespace(c[ns], b[ns], 0);
    } else if (!c[ns] && b[ns]) {
      try {
        c[ns] = b[ns];
      } catch {
        // Ignore if non-configurable
      }
    }
  }
}

installFirefoxChromePromiseBridge();

/**
 * Chrome reference error while running `processTailwindFeatures` in tailwindcss.
 *  To avoid this, we need to check if the globalThis.chrome is available and add fallback logic.
 */
const chrome = globalThis.chrome;

/**
 * Sets or updates an arbitrary cache with a new value or the result of an update function.
 */
const updateCache = async <D>(valueOrUpdate: ValueOrUpdate<D>, cache: D | null): Promise<D> => {
  // Type guard to check if our value or update is a function
  const isFunction = <D>(value: ValueOrUpdate<D>): value is (prev: D) => D | Promise<D> => {
    return typeof value === 'function';
  };

  // Type guard to check in case of a function, if its a Promise
  const returnsPromise = <D>(func: (prev: D) => D | Promise<D>): func is (prev: D) => Promise<D> => {
    // Use ReturnType to infer the return type of the function and check if it's a Promise
    return (func as (prev: D) => Promise<D>) instanceof Promise;
  };

  if (isFunction(valueOrUpdate)) {
    // Check if the function returns a Promise
    if (returnsPromise(valueOrUpdate)) {
      return valueOrUpdate(cache as D);
    } else {
      return valueOrUpdate(cache as D);
    }
  } else {
    return valueOrUpdate;
  }
};

/**
 * If one session storage needs access from content scripts, we need to enable it globally.
 * @default false
 */
let globalSessionAccessLevelFlag: StorageConfig['sessionAccessForContentScripts'] = false;

/**
 * Checks if the storage permission is granted in the manifest.json.
 */
function checkStoragePermission(storageEnum: StorageEnum): void {
  if (!chrome) {
    return;
  }

  if (chrome.storage[storageEnum] === undefined) {
    throw new Error(`Check your storage permission in manifest.json: ${storageEnum} is not defined`);
  }
}

/**
 * Creates a storage area for persisting and exchanging data.
 */
export function createStorage<D = string>(key: string, fallback: D, config?: StorageConfig<D>): BaseStorage<D> {
  let cache: D | null = null;
  let initedCache = false;
  let listeners: Array<() => void> = [];

  const storageEnum = config?.storageEnum ?? StorageEnum.Local;
  const liveUpdate = config?.liveUpdate ?? false;

  const serialize = config?.serialization?.serialize ?? ((v: D) => v);
  const deserialize = config?.serialization?.deserialize ?? (v => v as D);

  // Set global session storage access level for StoryType.Session, only when not already done but needed.
  if (
    globalSessionAccessLevelFlag === false &&
    storageEnum === StorageEnum.Session &&
    config?.sessionAccessForContentScripts === true
  ) {
    checkStoragePermission(storageEnum);
    chrome?.storage[storageEnum]
      .setAccessLevel({
        accessLevel: SessionAccessLevelEnum.ExtensionPagesAndContentScripts,
      })
      .catch(error => {
        console.warn(error);
        console.warn('Please call setAccessLevel into different context, like a background script.');
      });
    globalSessionAccessLevelFlag = true;
  }

  // Register life cycle methods
  const get = async (): Promise<D> => {
    checkStoragePermission(storageEnum);
    const value = await chrome?.storage[storageEnum].get([key]);

    if (!value) {
      return fallback;
    }

    return deserialize(value[key] as string) ?? fallback;
  };

  const _emitChange = () => {
    listeners.forEach(listener => listener());
  };

  const set = async (valueOrUpdate: ValueOrUpdate<D>) => {
    if (!initedCache) {
      cache = await get();
    }
    cache = await updateCache(valueOrUpdate, cache);

    await chrome?.storage[storageEnum].set({ [key]: serialize(cache) });
    _emitChange();
  };

  const subscribe = (listener: () => void) => {
    listeners = [...listeners, listener];

    return () => {
      listeners = listeners.filter(l => l !== listener);
    };
  };

  const getSnapshot = () => {
    return cache;
  };

  get().then(data => {
    cache = data;
    initedCache = true;
    _emitChange();
  });

  // Listener for live updates from the browser
  async function _updateFromStorageOnChanged(changes: { [key: string]: chrome.storage.StorageChange }) {
    // Check if the key we are listening for is in the changes object
    if (changes[key] === undefined) return;

    const valueOrUpdate: ValueOrUpdate<D> = deserialize(changes[key].newValue as string);

    if (cache === valueOrUpdate) return;

    cache = await updateCache(valueOrUpdate, cache);

    _emitChange();
  }

  // Register listener for live updates for our storage area
  if (liveUpdate) {
    chrome?.storage[storageEnum].onChanged.addListener(_updateFromStorageOnChanged);
  }

  return {
    get,
    set,
    getSnapshot,
    subscribe,
  };
}
