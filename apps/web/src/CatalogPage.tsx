import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from './api';
import { LoadError } from './LoadError';

/** Public rooms: search, member counts, Join / Open, "banned" (R7). */
export function CatalogPage({
  onOpenRoom,
  onNewRoom,
}: {
  onOpenRoom: (chatId: string) => void;
  onNewRoom: () => void;
}) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const rooms = useQuery({ queryKey: ['catalog', q.trim()], queryFn: () => api.catalog(q.trim()) });
  const join = useMutation({
    mutationFn: api.join,
    onSuccess: async (chat) => {
      void qc.invalidateQueries({ queryKey: ['catalog'] });
      // Open the room once it's in the list, so the layout doesn't bounce it.
      await qc.invalidateQueries({ queryKey: ['chats'] });
      onOpenRoom(chat.id);
    },
  });

  return (
    <div className="page">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <h1 style={{ fontSize: 20, margin: '0 0 12px', flex: 1 }}>Public rooms</h1>
        <button className="primary" onClick={onNewRoom}>
          + New room
        </button>
      </div>
      <input
        className="catalog-search"
        type="search"
        placeholder="Search by name or description"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
      />
      {rooms.isError && !rooms.data && (
        <LoadError what="rooms" onRetry={() => void rooms.refetch()} />
      )}
      {rooms.data?.length === 0 && (
        <p className="muted">
          {q.trim() ? `No public rooms match “${q.trim()}”.` : 'No public rooms yet.'}{' '}
          <button className="link" onClick={onNewRoom}>
            Create one
          </button>
        </p>
      )}
      <ul className="plain-list">
        {rooms.data?.map((r) => (
          <li key={r.id} className="catalog-item">
            <div className="info">
              <strong>#{r.name}</strong>{' '}
              <span className="muted">
                {r.memberCount} member{r.memberCount === 1 ? '' : 's'}
              </span>
              {r.description && <div className="muted">{r.description}</div>}
            </div>
            {r.joined ? (
              <button onClick={() => onOpenRoom(r.id)}>Open</button>
            ) : r.banned ? (
              <span className="error" title="An admin removed you from this room">
                banned
              </span>
            ) : (
              <button
                className="primary"
                onClick={() => join.mutate(r.id)}
                disabled={join.isPending}
              >
                Join
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
