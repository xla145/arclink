import type { CSSProperties } from "react";

export function Icon({
  name,
  size = 16,
  style,
}: {
  name:
    | "settings"
    | "close"
    | "phone"
    | "laptop"
    | "folder"
    | "chat"
    | "chevron"
    | "arrow"
    | "check"
    | "alert"
    | "refresh"
    | "terminal"
    | "link"
    | "search"
    | "sidebar"
    | "plus"
    | "external"
    | "copy"
    | "send"
    | "stop"
    | "microphone"
    | "down"
    | "branch"
    | "tool"
    | "sparkles"
    | "eye"
    | "edit";
  size?: number;
  style?: CSSProperties;
}) {
  const paths = {
    settings: (
      <>
        <path d="M2 4.5h2.5M7.5 4.5H14M2 11.5h6.5M11.5 11.5H14" />
        <circle cx="6" cy="4.5" r="1.5" />
        <circle cx="10" cy="11.5" r="1.5" />
      </>
    ),
    close: <path d="m4 4 8 8M12 4l-8 8" />,
    phone: (
      <>
        <rect x="4" y="1.5" width="8" height="13" rx="2" />
        <path d="M6.5 12h3" />
      </>
    ),
    laptop: (
      <>
        <rect x="2.5" y="3" width="11" height="8" rx="1.5" />
        <path d="M1.5 13h13" />
      </>
    ),
    folder: (
      <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
    ),
    chat: (
      <path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5A1.5 1.5 0 0 1 11.5 11H7l-2.8 2V11h-.2A1.5 1.5 0 0 1 3 9.5v-5Z" />
    ),
    chevron: <path d="m6.5 3.5 4.5 4.5-4.5 4.5" />,
    arrow: <path d="m9.5 3-5 5 5 5" />,
    check: <path d="m3.5 8 3 3 6-6" />,
    alert: (
      <>
        <circle cx="8" cy="8" r="6" />
        <path d="M8 4.5v4M8 11v.5" />
      </>
    ),
    refresh: (
      <>
        <path d="M13 5.5A5.5 5.5 0 1 0 13.2 10M13 2v4H9" />
      </>
    ),
    terminal: (
      <>
        <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
        <path d="m4 6 2 2-2 2M8 10h3" />
      </>
    ),
    link: (
      <>
        <path d="m6 10 4-4M5 6l1-1a3 3 0 0 1 4.2 4.2l-1 1M7 6l-1 1a3 3 0 0 0 4.2 4.2l1-1" />
      </>
    ),
    search: (
      <>
        <circle cx="7" cy="7" r="4.5" />
        <path d="m10.5 10.5 3 3" />
      </>
    ),
    sidebar: (
      <>
        <rect x="2" y="2.5" width="12" height="11" rx="2" />
        <path d="M6 2.5v11" />
      </>
    ),
    plus: <path d="M8 3.5v9M3.5 8h9" />,
    external: (
      <>
        <path d="M9.5 2.5h4v4M13.5 2.5l-6 6" />
        <path d="M12 9v3a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 12V5.5A1.5 1.5 0 0 1 4 4h3" />
      </>
    ),
    copy: (
      <>
        <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
        <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
      </>
    ),
    send: <path d="M8 13V3.5M4 7.5 8 3.5l4 4" />,
    stop: <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />,
    microphone: (
      <>
        <rect x="6" y="2" width="4" height="8" rx="2" />
        <path d="M4 7.5V8a4 4 0 0 0 8 0v-.5M8 12v2" />
      </>
    ),
    down: <path d="M8 3v9.5M4 8.5l4 4 4-4" />,
    branch: (
      <>
        <circle cx="5" cy="4" r="1.5" />
        <circle cx="5" cy="12" r="1.5" />
        <circle cx="11.5" cy="6" r="1.5" />
        <path d="M5 5.5v5M11.5 7.5c0 2-1.5 3-6.5 3" />
      </>
    ),
    tool: (
      <path d="M10.8 2.8a3.2 3.2 0 0 0-3.7 4.2L3 11.1a1.3 1.3 0 1 0 1.9 1.9L9 8.9a3.2 3.2 0 0 0 4.2-3.7l-1.7 1.7-1.8-.6-.6-1.8 1.7-1.7Z" />
    ),
    sparkles: (
      <>
        <path d="M8 2.2 9.3 6l3.7 1.3L9.3 8.6 8 12.3 6.7 8.6 3 7.3 6.7 6 8 2.2Z" />
        <path d="M12.7 10.5l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6.6-1.5Z" />
      </>
    ),
    eye: (
      <>
        <path d="M1.8 8s2.3-4 6.2-4 6.2 4 6.2 4-2.3 4-6.2 4-6.2-4-6.2-4Z" />
        <circle cx="8" cy="8" r="1.8" />
      </>
    ),
    edit: (
      <>
        <path d="M11.2 2.8a1.5 1.5 0 0 1 2.1 2.1L6 12.2l-3.2.8.8-3.2 7.6-7Z" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      {paths[name]}
    </svg>
  );
}
