import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { errorMessage, isSessionLost } from './errors';
import { sessionLost } from './session';
import { toast } from './toast';
import './styles.css';

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: {
      /** The form shows this mutation's error next to its fields: no toast. */
      inlineError?: boolean;
    };
  }
}

/*
 * Errors (DESIGN.md §13, step 16): a lost session goes back to sign-in from
 * any request. Forms show their own errors inline; every other failed action
 * is a toast. A first load that fails is shown by its page (with Retry); a
 * background refresh that fails keeps the old data and raises a toast.
 */
const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (err, query) => {
      if (isSessionLost(err)) return sessionLost(queryClient);
      if (query.state.data !== undefined) toast.error(errorMessage(err));
    },
  }),
  mutationCache: new MutationCache({
    onError: (err, _vars, _ctx, mutation) => {
      if (isSessionLost(err)) return sessionLost(queryClient);
      if (!mutation.meta?.inlineError) toast.error(errorMessage(err));
    },
  }),
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
