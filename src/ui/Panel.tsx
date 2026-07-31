import { useState, type ReactNode } from 'react';

type Props = {
  title: string;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
};

/** Collapsible rail group, so related controls read as one thing. */
export function Panel({ title, badge, defaultOpen = true, children }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="panel" data-open={open}>
      <button className="panel-head" onClick={() => setOpen((o) => !o)}>
        <span className="chev">{open ? '▾' : '▸'}</span>
        <span className="panel-title">{title}</span>
        {badge != null && <em className="panel-badge">{badge}</em>}
      </button>
      {open && <div className="panel-body">{children}</div>}
    </div>
  );
}
