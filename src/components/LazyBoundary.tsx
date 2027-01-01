import { Component, type ReactNode } from "react";
import { postNotice } from "../state/notices";

interface Props {
  /** Changing this key clears a previous failure so the user can retry opening a dialog. */
  resetKey: string;
  children: ReactNode;
}

interface State {
  failed: boolean;
}

/** Keeps a failed lazy dialog chunk from unmounting the whole drawing app. */
export class LazyBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    postNotice(`Could not open this window: ${msg}`, "error");
  }

  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
