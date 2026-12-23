/** How a 3D view is seen (see solids.ts). On its own so the MCP bridge can load it without the geometry. */
export const SOLID_VIEWS = ["iso-right", "iso-left", "front-right", "front-left"] as const;
export type SolidView = (typeof SOLID_VIEWS)[number];
