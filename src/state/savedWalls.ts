// Walls people saved by name, to use in other drawings. Kept in this browser (or the installed app).
import { WALL_PRESETS, type WallBuild, type WallPreset, readWall } from "../kernel/wallBuild";

const KEY = "temaricad.walls.v1";

export function savedWalls(): WallPreset[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    if (!Array.isArray(list)) return [];
    return list.flatMap((w) => {
      try {
        return typeof w?.name === "string" && w.name ? [{ id: `saved:${w.name}`, name: w.name as string, wall: readWall(w.wall) }] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

function store(walls: WallPreset[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(walls.map(({ name, wall }) => ({ name, wall }))));
    return true;
  } catch {
    return false;
  }
}

/** Keeps a wall under a name, in place of one saved under it before. False when it couldn't be stored. */
export function saveWall(name: string, wall: WallBuild): boolean {
  // Layers of this drawing mean nothing in another one.
  const layers = wall.layers.map(({ layer: _, ...l }) => l) as WallBuild["layers"];
  return store([...savedWalls().filter((w) => w.name !== name), { id: `saved:${name}`, name, wall: { ...wall, layers } }]);
}

export const forgetWall = (name: string): boolean => store(savedWalls().filter((w) => w.name !== name));

/** A starting wall or a saved one, by id or name. */
export const wallByName = (ref: string): WallPreset | undefined => [...savedWalls(), ...WALL_PRESETS].find((w) => w.id === ref || w.name === ref);
