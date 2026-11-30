import type { Flag } from '../types';

export const GEAR_BY_FLAG: Partial<Record<Flag, readonly string[]>> = {
  suspected_spine: ['Cervical collar', 'Spine board'],
  suspected_fracture: ['Air splint'],
  severe_bleeding: ['Tourniquet', 'IV fluids'],
  not_breathing: ['BVM', 'AED'],
  suspected_head_injury: ['Cervical collar', 'Spine board', 'Suction unit'],
};

export interface GearItem {
  item: string;
  flags: Flag[];
}

/** Auto-generated, de-duplicated gear prep list from detected flags. */
export function gearForFlags(flags: readonly Flag[]): GearItem[] {
  const map = new Map<string, Flag[]>();
  for (const flag of flags) {
    for (const item of GEAR_BY_FLAG[flag] ?? []) {
      map.set(item, [...(map.get(item) ?? []), flag]);
    }
  }
  return Array.from(map, ([item, f]) => ({ item, flags: f }));
}
