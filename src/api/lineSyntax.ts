// The in-app command line's way to call a registry command:
//   draw.circle center=100,50 r=24 id=c1
// Values that parse as JSON (numbers, true, lists, objects, quoted text) are
// JSON; anything else is plain text, so `12'-6"` and `0,0` work unquoted.
export interface ParsedCall {
  name: string;
  args: Record<string, unknown>;
}

function tokens(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote = "";
  let depth = 0;
  let escaped = false;
  for (const ch of text) {
    if (quote) {
      cur += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
    } else if (ch === '"' && (cur === "" || /[=[{,:]\s*$/.test(cur))) {
      quote = ch;
      cur += ch;
    } else if (ch === "[" || ch === "{") {
      depth++;
      cur += ch;
    } else if (ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (/\s/.test(ch) && depth <= 0) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function value(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Parse `name key=value ...`; null when the text is not shaped like a call. */
export function parseCall(text: string, isCommand?: (name: string) => boolean): ParsedCall | null {
  const [name, ...rest] = tokens(text.trim());
  if (!name || !/^[a-z][\w.-]*$/i.test(name)) return null;
  if (!(name.includes(".") || rest.length || isCommand?.(name))) return null;
  const args: Record<string, unknown> = {};
  for (const t of rest) {
    const eq = t.indexOf("=");
    if (eq <= 0) return null;
    args[t.slice(0, eq)] = value(t.slice(eq + 1));
  }
  return { name, args };
}

/** Each `key=value` argument's text as typed (quotes kept), from the same quote-aware tokens as parseCall. */
export function rawArgs(text: string): Record<string, string> {
  const raw: Record<string, string> = {};
  for (const t of tokens(text.trim()).slice(1)) {
    const eq = t.indexOf("=");
    if (eq > 0) raw[t.slice(0, eq)] = t.slice(eq + 1);
  }
  return raw;
}
