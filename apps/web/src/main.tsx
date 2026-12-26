import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import {createRoot} from 'react-dom/client';
import { queryClient } from './api/queryClient';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </QueryClientProvider>,
);
