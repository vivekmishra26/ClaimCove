import browser from 'webextension-polyfill';
import { STORES } from './stores';
import type { StoreId } from './types';

/**
 * Optional host permissions, one set of origins per store.
 *
 * - permissions.request() must run from a user gesture. The Options page calls
 *   requestStorePermission() directly from the toggle click handler.
 * - The background uses contains() to decide what it may script or fetch, and
 *   remove() when the user turns a store off again.
 */

interface PermissionsApi {
  contains(permissions: { origins: string[] }): Promise<boolean>;
  request(permissions: { origins: string[] }): Promise<boolean>;
  remove(permissions: { origins: string[] }): Promise<boolean>;
}

function api(): PermissionsApi {
  return (browser as unknown as { permissions: PermissionsApi }).permissions;
}

export function storeOrigins(storeId: StoreId): string[] {
  return [...STORES[storeId].origins];
}

export async function hasStorePermission(storeId: StoreId): Promise<boolean> {
  try {
    return await api().contains({ origins: storeOrigins(storeId) });
  } catch {
    return false;
  }
}

/** Must be called from a user gesture (e.g. a click in the Options page). */
export async function requestStorePermission(storeId: StoreId): Promise<boolean> {
  try {
    return await api().request({ origins: storeOrigins(storeId) });
  } catch {
    return false;
  }
}

/** Best effort: release a store's host permission when the store is turned off. */
export async function removeStorePermission(storeId: StoreId): Promise<void> {
  try {
    await api().remove({ origins: storeOrigins(storeId) });
  } catch {
    // Some browsers reject removing permissions that were never granted.
  }
}
