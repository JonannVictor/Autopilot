import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

/** The one empty state of the app: icon, title, what to do next and an optional action. */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  as: Heading = 'h3',
  id,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  as?: 'h2' | 'h3';
  id?: string;
}) {
  return (
    <div className="empty">
      {Icon && (
        <span className="empty-icon" aria-hidden>
          <Icon size={18} />
        </span>
      )}
      <Heading id={id} className="empty-title">
        {title}
      </Heading>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-actions">{action}</div>}
    </div>
  );
}
