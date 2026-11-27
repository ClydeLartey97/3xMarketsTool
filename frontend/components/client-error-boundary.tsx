"use client";

import { Component, ReactNode } from "react";

type ClientErrorBoundaryProps = {
  children: ReactNode;
  fallbackTitle?: string;
  fallbackBody?: string;
};

type ClientErrorBoundaryState = {
  hasError: boolean;
};

export class ClientErrorBoundary extends Component<ClientErrorBoundaryProps, ClientErrorBoundaryState> {
  state: ClientErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ClientErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <section className="border border-seam px-4 py-3">
          <h2 className="text-[13px] font-semibold text-ink">
            {this.props.fallbackTitle ?? "This section failed to load."}
          </h2>
          <p className="mt-1 text-[13px] text-ink/65">
            {this.props.fallbackBody ?? "Reload the page to try again."}
          </p>
        </section>
      );
    }

    return this.props.children;
  }
}
