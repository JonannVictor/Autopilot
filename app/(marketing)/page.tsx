import Link from 'next/link';
import { ArrowRight, LogIn } from 'lucide-react';

export default function Home() {
  return (
    <main className="hero">
      <div className="hero-inner">
        <div className="hero-eyebrow">
          <span className="hero-eyebrow-dot" aria-hidden="true" />
          Autopilot
        </div>
        <h1 className="hero-title">Seu marketing funcionando no automático.</h1>
        <p className="hero-sub">
          Uma IA que conhece sua empresa, cria a estratégia, produz conteúdos e prepara tudo para publicar — sem você
          precisar virar social media.
        </p>
        <div className="hero-cta">
          <Link className="btn primary lg" href="/signup">
            Criar conta
            <ArrowRight size={18} aria-hidden="true" className="btn-arrow" />
          </Link>
          <Link className="btn-quiet" href="/login">
            <LogIn size={17} aria-hidden="true" />
            Entrar
          </Link>
        </div>
      </div>
    </main>
  );
}
