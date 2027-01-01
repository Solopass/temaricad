// Windows that load their code when they are first opened. Each stands on its own: one that can't be loaded, or breaks, closes
// with a notice and can be opened again, and neither the drawing nor another open window is touched.
import { Component, type ComponentType, type ReactNode, Suspense, lazy, useState } from "react";
import { postNotice } from "../state/notices";

class WindowBoundary extends Component<{ onFail(): void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    postNotice(`Could not open this window: ${error instanceof Error ? error.message : String(error)}`, "error");
    this.props.onFail();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const early: (() => Promise<unknown>)[] = [];

/** `ahead`: fetched soon after the start (see `loadAhead`). Not for windows that need the large PDF reader. */
export function lazyWindow<P extends { onClose(): void }>(load: () => Promise<ComponentType<P>>, ahead = true): ComponentType<P> {
  // React keeps a failed load for good, so the next try needs a new lazy component.
  const make = () =>
    lazy(() =>
      load().then(
        (c) => ({ default: c as ComponentType<any> }),
        (e) => {
          current = make();
          throw e;
        },
      ),
    );
  let current = make();
  if (ahead) early.push(load);
  return function LazyWindow(props: P) {
    const [Window] = useState(() => current);
    return (
      <WindowBoundary onFail={props.onClose}>
        <Suspense fallback={null}>
          <Window {...props} />
        </Suspense>
      </WindowBoundary>
    );
  };
}

/**
 * Fetches the rest of the app's code once the drawing is on screen. The web version needs it: after an update the old files are
 * gone from the server, and a tab that is still open must be able to save. Browsers also open a file picker only right after
 * the click, not after a slow download. Returns what stops it.
 */
export function loadAhead(): () => void {
  let stopped = false;
  const timer = setTimeout(async () => {
    const first = [() => import("../state/fileCommands"), () => import("../state/originalPdf"), () => import("../agent/tools")];
    for (const load of [...first, ...early]) {
      if (stopped) return;
      await load().catch(() => {}); // tried again, and reported, when it is needed
    }
  }, 500);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
