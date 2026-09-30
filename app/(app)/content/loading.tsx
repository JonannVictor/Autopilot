export default function ContentLoading() {
  return (
    <main className="main" aria-busy="true">
      <div className="top">
        <div>
          <div className="eyebrow">CONTENT ENGINE</div>
          <h1 className="title">Conteúdos</h1>
          <div className="sub">Carregando os conteúdos…</div>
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
