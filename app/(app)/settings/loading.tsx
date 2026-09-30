export default function SettingsLoading() {
  return (
    <main className="main" aria-busy="true">
      <div className="top">
        <div>
          <div className="eyebrow">AUTOPILOT</div>
          <h1 className="title">Configurações</h1>
          <div className="sub">Carregando as configurações…</div>
        </div>
      </div>
      <div className="brand-page">
        <div className="card skeleton" />
      </div>
    </main>
  );
}
