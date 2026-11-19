import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { ErrorBoundary } from './components/error-boundary';
import './styles.css';
import './design-system.css';
import { AuthBoundary } from './features/auth/auth-boundary';

createRoot(document.getElementById('root')!).render(<React.StrictMode><ErrorBoundary><AuthBoundary><App /></AuthBoundary></ErrorBoundary></React.StrictMode>);
