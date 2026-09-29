export default function StrategyLoading() {
  return (
    <main className="main" aria-busy="true">
      <div className="top">
        <div>
          <div className="eyebrow">STRATEGY ENGINE</div>
          <h1 className="title">Estratégia</h1>
          <div className="sub">Carregando a estratégia…</div>
        </div>
      </div>
      <div className="brand-page">
        {[0, 1].map((i) => (
          <div className="card skeleton" key={i} />
        ))}
      </div>
    </main>
  );
}
