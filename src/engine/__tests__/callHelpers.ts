import type { BystanderEngine } from '../bystanderEngine';
import type { StoreHandle } from '../../state/storeCore';

/**
 * Pass J: nothing is dispatched until the caller's location is locked. Tests about the live 108
 * unit start the call and lock a spoken landmark straight away (as "सिल्क बोर्ड के पास" would).
 */
export async function startLocated(bystander: BystanderEngine, store: Pick<StoreHandle, 'dispatch'>, opts: { demo?: boolean } = { demo: true }): Promise<void> {
  const started = bystander.start(opts);
  store.dispatch({ type: 'LOCK_LOCATION', source: 'spoken_landmark', text: 'Silk Board flyover', quote: 'सिल्क बोर्ड के पास' });
  await started;
}
