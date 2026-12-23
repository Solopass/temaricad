/** How a 3D view is seen (see solids.ts). On its own so the MCP bridge can load it without the geometry. */
export const SOLID_VIEWS = ["iso-right", "iso-left", "front-right", "front-left"] as const;
export type SolidView = (typeof SOLID_VIEWS)[number];

/** A viewpoint anywhere around the solids. Angles are degrees. */
export interface OrbitView {
  /** 0 looks straight at the front. Positive walks to the right, so the right side comes into view. -180 to 180. */
  turn: number;
  /** How far the view looks down: 0 is level, 90 from straight above. Negative looks up. */
  tilt: number;
  /** Strength of the perspective: the angle the solids fill for the eye. 0 = none (parallel lines stay parallel). */
  perspective: number;
  /** With perspective: how far the viewer stands to the right of, and above, the spot straight in front, in parts of the distance. For matching a picture. */
  shiftX?: number;
  shiftY?: number;
}
export type ViewSpec = SolidView | OrbitView;

export const MAX_PERSPECTIVE = 100;
export const MAX_SHIFT = 2;
/** Ready-made perspective views, by name. */
export const PERSPECTIVE_VIEWS: Record<"perspective-right" | "perspective-left", OrbitView> = {
  "perspective-right": { turn: 35, tilt: 20, perspective: 35 },
  "perspective-left": { turn: -35, tilt: 20, perspective: 35 },
};
export const VIEW_NAMES = [...SOLID_VIEWS, "perspective-right", "perspective-left"] as const;
export type ViewName = (typeof VIEW_NAMES)[number];
