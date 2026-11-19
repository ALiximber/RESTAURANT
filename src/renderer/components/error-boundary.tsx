import { Component, type ReactNode } from 'react';
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <main className="fatal"><h1>No pudimos mostrar la ventana</h1><p>Reinicia MesaCloud Local. La información guardada permanece en tu equipo.</p><button className="button button-primary" onClick={() => location.reload()}>Volver a cargar</button></main>;
    return this.props.children;
  }
}
