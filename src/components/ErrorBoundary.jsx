import { Component } from 'react';
import { lock } from '../lib/vault.js';
import { clearKeyCache } from '../lib/codes.js';

/**
 * Last line of defence against a blank page: if rendering throws, lock the vault (the key is
 * dropped; nothing stored is touched) and show a short explanation with a Reload button.
 * No error details are shown or logged, since they could contain account data.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    try {
      lock();
      clearKeyCache();
    } catch {
      // Nothing else to do; the reload below starts from a locked state anyway.
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex min-h-dvh items-center justify-center px-4">
        <div role="alert" className="card w-full max-w-md p-6">
          <h1 className="text-lg font-semibold text-fg">Something went wrong</h1>
          <p className="mt-2 text-sm text-muted">
            PulseAuth hit an unexpected error and locked your vault. Nothing stored was changed or deleted. Reload the
            page to continue.
          </p>
          <button type="button" className="btn btn-primary mt-4 w-full" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}
