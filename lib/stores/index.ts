import type { StoreId } from '../types';
import { epicStore } from './epic';
import { gogStore, indieGalaStore, primeStore } from './stubs';
import { steamStore } from './steam';
import type { StoreModule } from './types';

export type { StoreModule, DetectLoginOptions } from './types';

/** The store registry. Add new modules here (see CONTRIBUTING.md). */
export const STORES: Record<StoreId, StoreModule> = {
  epic: epicStore,
  steam: steamStore,
  gog: gogStore,
  indiegala: indieGalaStore,
  prime: primeStore,
};
