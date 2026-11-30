import { useCallback, useEffect, useState } from 'react';

/**
 * What the centre pane shows, kept in the URL hash so reloads and links reopen
 * it. Hand-rolled: the stack has no router library.
 */
export type Route =
  | { page: 'home' }
  /** A room or a DM. */
  | { page: 'chat'; chatId: string }
  | { page: 'rooms' }
  | { page: 'contacts' }
  | { page: 'sessions' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/');
  switch (parts[0]) {
    case 'chat':
    case 'room': // links from before step 10
      return parts[1] && UUID.test(parts[1])
        ? { page: 'chat', chatId: parts[1] }
        : { page: 'home' };
    case 'rooms':
      return { page: 'rooms' };
    case 'contacts':
      return { page: 'contacts' };
    case 'sessions':
      return { page: 'sessions' };
    default:
      return { page: 'home' };
  }
}

export function routeHref(route: Route): string {
  return route.page === 'chat'
    ? `#/chat/${route.chatId}`
    : route.page === 'home'
      ? '#/'
      : `#/${route.page}`;
}

/** Current route plus a navigate function (`replace` avoids a history entry). */
export function useRoute(): [Route, (route: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  const navigate = useCallback((next: Route, replace = false) => {
    const href = routeHref(next);
    if (replace) {
      window.history.replaceState(null, '', href);
      setRoute(next);
    } else {
      window.location.hash = href; // fires hashchange
    }
  }, []);
  return [route, navigate];
}
