// What covers the floor, walls and ceiling of a room, as the room finish schedule lists it, and what is usual in a house.
import { WORDS_LENGTH } from "./openingTags";
import type { RoomFinish } from "./types";

export const FINISH_WORDS = ["floor", "base", "walls", "ceiling", "remarks"] as const;
/** Longest room number. */
export const ROOM_NUMBER_LENGTH = 8;

/** Null when nothing of it can be used. */
export function readFinish(raw: unknown): RoomFinish | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const out: RoomFinish = {};
  for (const k of FINISH_WORDS) if (typeof r[k] === "string" && (r[k] as string).trim()) out[k] = (r[k] as string).slice(0, WORDS_LENGTH);
  if (typeof r.height === "number" && Number.isFinite(r.height) && r.height > 0) out.height = r.height;
  return Object.keys(out).length ? out : null;
}

const named = (list: string) => new RegExp(`\\b(${list})s?\\b`, "i");
const GARAGE = named("garage|carport|workshop");
const PLANT = named("mechanical|mech|plant room|boiler room|furnace room|storage|store room|unfinished");
const WET = named("bath|bathroom|washroom|restroom|powder|powder room|shower|shower room|toilet|lavatory|wc|w\\.c|ensuite|en-suite");
/** With a tub or a shower. */
const WASH = named("bath|bathroom|shower|shower room|ensuite|en-suite");
const TILED = named("kitchen|kitchenette|laundry|utility|mud room|mudroom|entry|foyer|vestibule|pantry");
const SOFT = named("bed|bedroom|master|guest room|nursery|closet|wardrobe|dressing room|walk-in|wic");
const PAINTED = "GYPSUM BOARD, PAINTED";

/** What a room with this name usually gets in a house. A proposal: nobody has chosen it. */
export function usualFinish(name: string): RoomFinish {
  if (GARAGE.test(name)) return { floor: "CONCRETE, SEALED", base: "NONE", walls: PAINTED, ceiling: PAINTED };
  // "Master Bath" is a bathroom, and "Kitchen / Living" has one floor.
  if (WET.test(name)) return { floor: "TILE", base: "TILE", walls: PAINTED, ceiling: PAINTED, remarks: `MOISTURE-RESISTANT BOARD${WASH.test(name) ? ", TILE AT TUB AND SHOWER" : ""}` };
  if (PLANT.test(name)) return { floor: "CONCRETE, SEALED", base: "VINYL", walls: PAINTED, ceiling: PAINTED };
  if (/living|dining|family|great room/i.test(name)) return { floor: "WOOD", base: "WOOD, PAINTED", walls: PAINTED, ceiling: PAINTED };
  if (TILED.test(name)) return { floor: "TILE", base: "WOOD, PAINTED", walls: PAINTED, ceiling: PAINTED };
  if (SOFT.test(name)) return { floor: "CARPET", base: "WOOD, PAINTED", walls: PAINTED, ceiling: PAINTED };
  return { floor: "WOOD", base: "WOOD, PAINTED", walls: PAINTED, ceiling: PAINTED };
}
