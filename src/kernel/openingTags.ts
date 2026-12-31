// The numbers of doors and windows on a floor plan are plain shapes, known by these names. They are notes about the
// building and no part of it: no room gets smaller by one, and dimensions don't go around them.
import type { Entity, WallOpening } from "./types";

export const DOOR_NUMBERS = "door numbers";
export const WINDOW_NUMBERS = "window numbers";
export const isOpeningNumber = (e: Entity): boolean => !!e.tags?.some((t) => t === DOOR_NUMBERS || t === WINDOW_NUMBERS);

/** Titles under views, and the marks for sections, elevations, details and gridlines (state/viewMarks). */
export const VIEW_TITLE = "view title";
export const MARK_TAGS = { section: "section mark", elevation: "elevation mark", detail: "detail mark", grid: "gridline" } as const;
const VIEW_MARKS = new Set<string>([VIEW_TITLE, ...Object.values(MARK_TAGS)]);
export const isViewMark = (e: Entity): boolean => !!e.tags?.some((t) => VIEW_MARKS.has(t));
/** Notes about the building that are drawn as shapes, and are no part of it. */
export const isPlanNote = (e: Entity): boolean => isOpeningNumber(e) || isViewMark(e);

/** Longest mark, and longest type or remark, in letters. */
export const MARK_LENGTH = 8;
export const WORDS_LENGTH = 200;
type ScheduleFields = Pick<WallOpening, "mark" | "height" | "sill" | "type" | "roughOpening" | "hardware" | "remarks">;
/** What a file says about a door or window for the schedule, without what can't be right. */
export function scheduleFields(raw: Partial<Record<keyof ScheduleFields, unknown>>): ScheduleFields {
  const words = (v: unknown, most: number) => (typeof v === "string" && v.trim() && v.length <= most ? v : undefined);
  const size = (v: unknown, zero: boolean) => (typeof v === "number" && Number.isFinite(v) && (zero ? v >= 0 : v > 0) ? v : undefined);
  const all = { mark: words(raw.mark, MARK_LENGTH), height: size(raw.height, false), sill: size(raw.sill, true), type: words(raw.type, WORDS_LENGTH), roughOpening: words(raw.roughOpening, WORDS_LENGTH), hardware: words(raw.hardware, WORDS_LENGTH), remarks: words(raw.remarks, WORDS_LENGTH) };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as ScheduleFields;
}
