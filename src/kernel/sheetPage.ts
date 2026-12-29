// What a page of a PDF shows, as shapes and texts instead of a picture: made by io/pdfSheet, read by kernel/sheetDims and
// kernel/readPanels. Everything is in points of paper (1/72 inch) from the lower left corner, x to the right and y up.
import type { Vec2 } from "./vec";

export interface SheetShape {
  pts: Vec2[];
  closed: boolean;
  /** Colors as #rrggbb, "pattern" for a hatch, null where it isn't filled or has no line. */
  fill: string | null;
  stroke: string | null;
  /** How wide its line is on paper. */
  width?: number;
  dashed?: true;
  /** Part of it lies outside of what the page shows. */
  cut?: true;
  /** Some of its sides stand for curves. */
  curved?: true;
  /** The name of the PDF layer it is on, when the file has layers. */
  layer?: string;
}
export interface SheetDot {
  c: Vec2;
  r: number;
  /** How wide the line around it is, which makes the dot look larger by as much. */
  edge?: number;
  fill: string | null;
  stroke: string | null;
  layer?: string;
}
export interface SheetText {
  text: string;
  /** Its middle. */
  c: Vec2;
  /** Along the writing, and across it. */
  w: number;
  h: number;
  /** Which way it runs, in radians. */
  angle: number;
  layer?: string;
}
export interface SheetPage {
  width: number;
  height: number;
  /** In the order they are drawn: later ones cover earlier ones. */
  shapes: SheetShape[];
  dots: SheetDot[];
  texts: SheetText[];
  /** How much of the page pictures cover, 0 to 1. A scan is one picture. */
  pictured: number;
  /** Where they lie, by their corners. */
  pictures?: Vec2[][];
  /** There was more than could be read. */
  more?: true;
}

export const POINT_MM = 25.4 / 72;
