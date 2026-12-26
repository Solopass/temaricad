// What the local agent is asked when the user hands it the notes on the drawing.
import type { CadDocument } from "../kernel/types";
import { notesOf } from "../state/aiNotes";
import { toolGroupsFor } from "./instructions";

/** Null when no note is open. Questions wait for the user, so they don't count. */
export function notesRequest(doc: CadDocument): { text: string; full: string; groups?: string } | null {
  const open = notesOf(doc).filter((n) => n.state === "open");
  if (!open.length) return null;
  // One note that could need any tool, and all of them are offered.
  const each = open.map((n) => toolGroupsFor(n.said.map((s) => s.text).join("\n"), doc));
  const groups = each.includes(undefined) ? undefined : [...new Set(each.flatMap((g) => g!.split(",")))].join(",");
  const many = open.length === 1 ? "the open note" : `the ${open.length} open notes`;
  return {
    text: `Do ${many} on the drawing`,
    full: [
      `The user put notes on the open drawing. Do ${many}.`,
      "1. Call list_notes. It says what each note asks and what it marks.",
      "2. Do one note at a time, with the other tools. Change only what the note asks for.",
      "3. After each note call answer_note with did: what you changed, in one or two sentences with the sizes. When a note isn't clear or can't be done with your tools, change nothing for it and call answer_note with question.",
      "4. Go on until no note is open. Then say in one sentence what you did.",
    ].join("\n"),
    ...(groups ? { groups } : {}),
  };
}
