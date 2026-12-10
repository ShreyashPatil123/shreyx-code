import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let message = error?.message || 'An unexpected error occurred.';
    try {
      const parsed = JSON.parse(message) as { error?: string; operationType?: string; path?: string };
      if (parsed && typeof parsed.error === 'string') {
        message = parsed.path
          ? `${parsed.error} (${parsed.operationType || 'firestore'} on ${parsed.path})`
          : parsed.error;
      }
    } catch {
      // Non-JSON error message
    }
    return { hasError: true, message };
  }

  componentDidCatch(error: Error): void {
    console.error('ShreyX Code ErrorBoundary:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[var(--sx-canvas)] p-6 text-[var(--sx-text-primary)]">
          <div className="w-full max-w-md rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-6">
            <h1 className="text-[16px] font-semibold">Something went wrong</h1>
            <p className="mt-2 text-[13px] text-[var(--sx-text-secondary)]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 inline-flex h-9 items-center rounded-[var(--sx-radius-sm)] bg-[var(--sx-accent)] px-4 text-[13px] font-medium text-[var(--sx-accent-fg)]"
            >
              Reload workspace
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
