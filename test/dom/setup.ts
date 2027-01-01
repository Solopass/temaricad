// A browser-like DOM (happy-dom) for the few tests that need one: React components and the
// canvas controller. Everything else in this repo runs headless, with no `window`, and
// code such as api/host.ts behaves differently when a window exists, so the DOM must not
// leak into other test files.
//
// Use it like this, as the FIRST import of a test file:
//
//   import { installDom, uninstallDom } from "./setup";
//   installDom();
//   afterAll(uninstallDom);
//
// then import the modules under test with `await import(...)` after installDom().
import { GlobalRegistrator } from "@happy-dom/global-registrator";

export interface RecordedCtx extends CanvasRenderingContext2D {
  /** Every method call, in order: [name, args]. */
  calls: [string, unknown[]][];
}

/** A 2D context that records what is drawn. happy-dom has no canvas, so this stands in for one. */
export function recordingContext(): RecordedCtx {
  const calls: [string, unknown[]][] = [];
  const props: Record<string, unknown> = {};
  return new Proxy(props, {
    get(t, p: string) {
      if (p === "calls") return calls;
      if (p in t) return t[p];
      if (p === "measureText") return (s: string) => ({ width: String(s).length * 6 });
      if (p === "canvas") return { width: 800, height: 600 };
      return (...args: unknown[]) => {
        calls.push([p, args]);
      };
    },
    set(t, p: string, v) {
      t[p] = v;
      // Record style changes too, so a test can see which fill rule or colour a call used.
      calls.push([`set:${p}`, [v]]);
      return true;
    },
  }) as unknown as RecordedCtx;
}

let installed = false;

export function installDom() {
  if (installed) return;
  installed = true;
  GlobalRegistrator.register({ url: "http://localhost/", width: 1024, height: 768 });
  const g = globalThis as Record<string, unknown>;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  if (!g.ResizeObserver) {
    g.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  // Every canvas gets its own recording context.
  const proto = (globalThis as unknown as { HTMLCanvasElement: { prototype: { getContext: unknown } } }).HTMLCanvasElement.prototype;
  const ctxs = new WeakMap<object, RecordedCtx>();
  proto.getContext = function (this: object) {
    let c = ctxs.get(this);
    if (!c) ctxs.set(this, (c = recordingContext()));
    return c;
  };
}

export function uninstallDom() {
  if (!installed) return;
  installed = false;
  delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  return GlobalRegistrator.unregister();
}
