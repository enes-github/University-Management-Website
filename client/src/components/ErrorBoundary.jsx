import { Component } from 'react';

/** Catches rendering errors in one page so the rest of the portal keeps working. */
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error(error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card">
        <div className="empty">
          <span className="empty-icon">⚠</span>
          <strong>This page ran into a problem</strong>
          <p className="muted">{this.state.error.message}</p>
          <button className="button" onClick={() => window.location.reload()}>
            Reload page
          </button>
        </div>
      </div>
    );
  }
}
