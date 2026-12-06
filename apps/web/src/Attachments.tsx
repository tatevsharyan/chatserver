import { formatBytes, type Attachment } from '@chat/shared';

/** A message's files: inline previews for images, download cards for the rest. */
export function Attachments({ files }: { files: Attachment[] }) {
  if (files.length === 0) return null;
  return (
    <div className="attachments">
      {files.map((f) => (
        <figure key={f.id} className="attachment">
          {f.isImage ? (
            <a href={`/files/${f.id}?inline=1`} target="_blank" rel="noopener" title={f.name}>
              <img
                className="attachment-image"
                src={`/files/${f.id}?inline=1`}
                alt={f.comment ?? f.name}
                loading="lazy"
              />
            </a>
          ) : (
            <a className="attachment-file" href={`/files/${f.id}`} download={f.name}>
              <span aria-hidden>📄</span>
              <span className="attachment-name">{f.name}</span>
              <span className="muted">{formatBytes(f.size)}</span>
            </a>
          )}
          {f.comment && <figcaption className="body">{f.comment}</figcaption>}
        </figure>
      ))}
    </div>
  );
}
