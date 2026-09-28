export default function BrandLoading() {
  return (
    <main className="main" aria-busy="true">
      <div className="top">
        <div>
          <div className="eyebrow">BRAND BRAIN</div>
          <h1 className="title">Minha marca</h1>
          <div className="sub">Carregando o Brand Brain…</div>
        </div>
      </div>
      <div className="brand-page">
        {[0, 1, 2].map((i) => (
          <div className="card skeleton" key={i} />
        ))}
      </div>
    </main>
  );
}
