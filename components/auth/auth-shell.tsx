import Link from 'next/link';

export function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <main className="auth">
      <div className="card auth-card">
        <Link href="/" className="brand">
          Auto<span>pilot</span>
        </Link>
        <h1 className="title">{title}</h1>
        {subtitle && <p className="sub">{subtitle}</p>}
        <div className="section">{children}</div>
      </div>
    </main>
  );
}
