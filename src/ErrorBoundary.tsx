import { Component, type ReactNode } from "react";

/** Keeps an error in one part of the interface from taking the whole app
 * down: without a boundary React removes everything and leaves a black screen.
 * The part is replaced by `fallback`, which gets the error's message. */
export class ErrorBoundary extends Component<{ fallback: (message: string) => ReactNode; children: ReactNode }, { message: string | null }> {
  state = { message: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown) {
    console.error(error);
  }

  render() {
    return this.state.message === null ? this.props.children : this.props.fallback(this.state.message);
  }
}
