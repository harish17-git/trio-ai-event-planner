import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Top-level React ErrorBoundary that catches unexpected render errors
 * and presents an accessible recovery screen without losing saved brief data.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'An unexpected rendering error occurred.';
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('TRIO UI ErrorBoundary caught an error:', error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[#FAF9F6] text-[#1C1917] flex items-center justify-center p-6">
        <div
          role="alert"
          className="max-w-lg w-full bg-white border border-[#7A1F2B]/30 rounded-xl p-6 space-y-4"
        >
          <div className="flex items-start gap-3 text-[#7A1F2B]">
            <AlertTriangle className="w-5 h-5 mt-0.5 shrink-0" />
            <div className="space-y-1">
              <h1 className="text-lg font-bold text-[#1C1917]">Something went wrong</h1>
              <p className="text-xs text-[#665E57] leading-relaxed">
                TRIO encountered an unexpected error while rendering this view. Your saved Event Brief remains stored locally.
              </p>
              {this.state.errorMessage && (
                <p className="text-xs font-mono text-[#7A1F2B] bg-[#FBF2F3] px-3 py-2 rounded-lg mt-2">
                  {this.state.errorMessage}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#7A1F2B] hover:bg-[#5F1620] rounded-lg transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Try again
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="px-4 py-2 text-xs font-medium text-[#1C1917] bg-[#F3F0EB] hover:bg-[#E6E1D9] rounded-lg transition-colors"
            >
              Reload page
            </button>
          </div>
        </div>
      </div>
    );
  }
}
