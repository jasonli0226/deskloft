import { Component, lazy, Suspense, useState, type ReactNode } from "react";
import type { TerminalViewProps } from "./TerminalView";

const loadView = () =>
  lazy(() => import("./TerminalView").then((module) => ({ default: module.TerminalView })));

/** Replaced after a failure, because React keeps the result of the first try. */
let LoadedView = loadView();

interface BoundaryProps {
  onRetry: () => void;
  children: ReactNode;
}

class LoadBoundary extends Component<BoundaryProps, { hasFailed: boolean }> {
  state = { hasFailed: false };

  static getDerivedStateFromError() {
    return { hasFailed: true };
  }

  render() {
    if (!this.state.hasFailed) return this.props.children;
    return (
      <div className="control-note" role="alert">
        <p>The terminal could not be loaded. If trying again does not help, reload the page.</p>
        <button type="button" className="toolbar-btn" onClick={this.props.onRetry}>
          Try again
        </button>
      </div>
    );
  }
}

/** Loads xterm.js only when a terminal is shown. */
export function TerminalLoader(props: TerminalViewProps) {
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    LoadedView = loadView();
    setAttempt((n) => n + 1);
  };
  return (
    <LoadBoundary key={attempt} onRetry={retry}>
      <Suspense fallback={<div className="control-note">Loading the terminal…</div>}>
        <LoadedView key={props.terminalId} {...props} />
      </Suspense>
    </LoadBoundary>
  );
}
