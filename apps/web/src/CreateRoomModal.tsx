import { ROOM_DESCRIPTION_MAX, ROOM_NAME_MAX } from '@chat/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from './api';
import { Modal } from './Modal';

export function CreateRoomModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (chatId: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const create = useMutation({
    mutationFn: () =>
      api.createRoom({ name, description, visibility: isPrivate ? 'private' : 'public' }),
    onSuccess: async (chat) => {
      void qc.invalidateQueries({ queryKey: ['catalog'] });
      await qc.invalidateQueries({ queryKey: ['chats'] });
      onCreated(chat.id);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Modal title="New room" onClose={onClose}>
      <form className="modal-body form" onSubmit={submit}>
        <label>
          Name
          <input
            placeholder="letters, digits, _ and -"
            value={name}
            maxLength={ROOM_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            required
            autoFocus
          />
        </label>
        <label>
          Description <span className="muted">(optional)</span>
          <textarea
            value={description}
            maxLength={ROOM_DESCRIPTION_MAX}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={isPrivate}
            onChange={(e) => setIsPrivate(e.target.checked)}
          />{' '}
          Private: invite only, not listed in the catalog
        </label>
        {create.error && <p className="error">{create.error.message}</p>}
        <div>
          <button type="submit" className="primary" disabled={create.isPending}>
            Create room
          </button>
        </div>
      </form>
    </Modal>
  );
}
