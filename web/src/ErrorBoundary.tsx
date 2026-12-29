import { Component, type ReactNode } from 'react';

/** A rendering bug should show what went wrong, not a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="centered">
        <div className="panel">
          <h1>Something broke</h1>
          <pre className="error" style={{ whiteSpace: 'pre-wrap' }}>{this.state.error.stack ?? this.state.error.message}</pre>
          <button onClick={() => location.reload()}>Reload</button>
        </div>
      </main>
    );
  }
}
