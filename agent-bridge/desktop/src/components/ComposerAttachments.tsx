import { useRef } from "react";
import {
  attachmentImageSource,
  type ComposerAttachment,
} from "./composerAttachmentFiles";
import { Icon } from "./Icons";
import "./composerAttachments.css";

export function ComposerAttachmentPicker({
  disabled,
  onFiles,
}: {
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="选择对话附件"
        onChange={(event) => {
          onFiles(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      <button
        type="button"
        className="chat-composer-icon-btn"
        aria-label="添加附件"
        title="添加附件（也可拖放或粘贴）"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Icon name="plus" size={16} />
      </button>
    </>
  );
}

export function ComposerAttachmentStrip({
  attachments,
  onRemove,
}: {
  attachments: ComposerAttachment[];
  onRemove: (id: string) => void;
}) {
  if (!attachments.length) return null;
  return (
    <ul className="chat-attachment-strip" aria-label="待发送附件">
      {attachments.map((file) => (
        <li
          className={`chat-attachment-chip ${file.kind}`}
          key={file.id}
          title={file.name}
        >
          {file.kind === "image" ? (
            <img src={attachmentImageSource(file.encoded)} alt={file.name} />
          ) : (
            <span>{file.name}</span>
          )}
          <button
            type="button"
            className="chat-attachment-remove"
            aria-label={`移除附件 ${file.name}`}
            onClick={() => onRemove(file.id)}
          >
            <Icon name="close" size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
}
