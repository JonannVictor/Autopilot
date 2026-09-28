/** Plain form POST to /auth/signout: works without JavaScript and cannot be triggered by a link. */
export function SignOutButton({ className = 'btn' }: { className?: string }) {
  return (
    <form action="/auth/signout" method="post">
      <button className={className} type="submit">
        Sair
      </button>
    </form>
  );
}
