import type { ReactNode } from 'react';

/** Top of every app page: eyebrow, title, a short description and optional actions. */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  children,
}: {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        <div className="eyebrow">{eyebrow}</div>
        <h1 className="title">{title}</h1>
        {description && <p className="sub">{description}</p>}
        {children}
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
}
