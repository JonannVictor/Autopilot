import { Activity, Heart, MessageCircle, Repeat2, Save, Users } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { listContentItems } from '@/lib/content/repository';
import { CHECKPOINTS } from '@/lib/insights/policy';
import { getPublicationMetrics, listMetricSnapshots } from '@/lib/insights/repository';
import type { MetricSnapshot, PublicationMetrics } from '@/lib/insights/types';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { listPublicationsByContent } from '@/lib/publishing/repository';
import type { Publication } from '@/lib/publishing/types';
import type { ContentItem } from '@/lib/content/types';
import { createClient } from '@/lib/supabase/server';

type InsightRow = {
  content: ContentItem;
  publication: Publication;
  metrics: PublicationMetrics | null;
  snapshot: MetricSnapshot | null;
};

const numberFormat = new Intl.NumberFormat('pt-BR');
const metricKeys = {
  reach: 'reach',
  likes: 'likes',
  comments: 'comments',
  shares: 'shares',
  saves: 'saved',
} as const;

function metricValue(snapshot: MetricSnapshot | null, key: keyof typeof metricKeys, isStory: boolean): number | null {
  if (isStory && key === 'saves') return null;
  const value = snapshot?.metricValues[metricKeys[key]];
  return typeof value === 'number' ? value : null;
}

function displayMetric(value: number | null): string {
  return value === null ? '—' : numberFormat.format(value);
}

function checkpointStatus(metrics: PublicationMetrics | null, snapshot: MetricSnapshot | null): string {
  if (snapshot) return 'collected';
  if (!metrics) return '—';
  const latest = [...CHECKPOINTS[metrics.mediaKind]].reverse()
    .map((spec) => metrics.checkpoints[spec.name])
    .find((checkpoint) => checkpoint !== undefined);
  return latest?.status ?? '—';
}

function publishedDate(publication: Publication): string {
  const value = publication.completedAt ?? publication.createdAt;
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

function sumMetric(rows: InsightRow[], key: keyof typeof metricKeys): string {
  const values = rows
    .map((row) => metricValue(row.snapshot, key, row.content.format === 'story'))
    .filter((value): value is number => value !== null);
  return values.length ? numberFormat.format(values.reduce((sum, value) => sum + value, 0)) : '—';
}

export default async function InsightsPage() {
  const { organization } = await requireCurrentOrganization();
  const supabase = await createClient();

  let rows: InsightRow[];
  try {
    const [items, publications] = await Promise.all([
      listContentItems(supabase, organization.id),
      listPublicationsByContent(supabase, organization.id),
    ]);

    const published = items.flatMap((content) => {
      const publication = publications.get(content.id);
      return publication?.status === 'published' ? [{ content, publication }] : [];
    });

    rows = await Promise.all(published.map(async ({ content, publication }) => {
      const [metrics, snapshots] = await Promise.all([
        getPublicationMetrics(supabase, organization.id, publication.id),
        listMetricSnapshots(supabase, organization.id, publication.id),
      ]);
      return { content, publication, metrics, snapshot: snapshots.at(-1) ?? null };
    }));
    rows.sort((a, b) => (b.publication.completedAt ?? b.publication.createdAt).localeCompare(a.publication.completedAt ?? a.publication.createdAt));
  } catch (error) {
    console.error('[insights] load failed', error);
    return (
      <main className="main">
        <PageHeader eyebrow="Instagram Insights" title="Insights" description="Resultados das publicações do Instagram." />
        <div className="alert error" role="alert">Não foi possível carregar os insights agora. Recarregue a página em instantes.</div>
      </main>
    );
  }

  const totalReach = sumMetric(rows, 'reach');
  const totalLikes = sumMetric(rows, 'likes');
  const totalComments = sumMetric(rows, 'comments');
  const totalShares = sumMetric(rows, 'shares');
  const totalSaves = sumMetric(rows, 'saves');

  return (
    <main className="main">
      <PageHeader
        eyebrow="Instagram Insights"
        title="Insights"
        description="Métricas coletadas das publicações. Os dados são somente leitura e usam o snapshot mais recente disponível de cada publicação."
      />

      <div className="page-stack insights-page">
        <section className="insights-summary" aria-label="Totais do período">
          <div className="card insights-stat">
            <span className="insights-stat-label"><Users size={15} aria-hidden /> Alcance</span>
            <strong>{totalReach}</strong>
          </div>
          <div className="card insights-stat">
            <span className="insights-stat-label"><Heart size={15} aria-hidden /> Curtidas</span>
            <strong>{totalLikes}</strong>
          </div>
          <div className="card insights-stat">
            <span className="insights-stat-label"><MessageCircle size={15} aria-hidden /> Comentários</span>
            <strong>{totalComments}</strong>
          </div>
          <div className="card insights-stat">
            <span className="insights-stat-label"><Repeat2 size={15} aria-hidden /> Compartilhamentos</span>
            <strong>{totalShares}</strong>
          </div>
          <div className="card insights-stat">
            <span className="insights-stat-label"><Save size={15} aria-hidden /> Salvamentos</span>
            <strong>{totalSaves}</strong>
          </div>
        </section>

        <section className="card insights-card">
          <div className="card-header insights-heading">
            <div>
              <div className="eyebrow">DESEMPENHO POR PUBLICAÇÃO</div>
              <h2 className="strategy-section-title">Publicações</h2>
              <p className="hint">Todas as publicações com métricas disponíveis nesta organização · {rows.length} {rows.length === 1 ? 'publicação' : 'publicações'}</p>
            </div>
            <Activity size={20} aria-hidden />
          </div>

          {rows.length === 0 ? (
            <p className="hint">Ainda não há publicações coletadas para esta organização.</p>
          ) : (
            <div className="insights-table-wrap">
              <table className="insights-table">
                <thead>
                  <tr>
                    <th>Data</th>
                    <th>Tipo</th>
                    <th>Título</th>
                    <th>Alcance</th>
                    <th>Curtidas</th>
                    <th>Comentários</th>
                    <th>Compart.</th>
                    <th>Salvamentos</th>
                    <th>Coleta</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ content, publication, metrics, snapshot }) => {
                    const story = content.format === 'story';
                    return (
                      <tr key={publication.id}>
                        <td className="insights-date">{publishedDate(publication)}</td>
                        <td><span className={`insights-kind ${story ? 'story' : 'feed'}`}>{story ? 'Story' : 'Post'}</span></td>
                        <td className="insights-title" title={content.title}>{content.title}</td>
                        <td>{displayMetric(metricValue(snapshot, 'reach', story))}</td>
                        <td>{displayMetric(metricValue(snapshot, 'likes', story))}</td>
                        <td>{displayMetric(metricValue(snapshot, 'comments', story))}</td>
                        <td>{displayMetric(metricValue(snapshot, 'shares', story))}</td>
                        <td>{displayMetric(metricValue(snapshot, 'saves', story))}</td>
                        <td><span className={`insights-checkpoint ${checkpointStatus(metrics, snapshot)}`}>{checkpointStatus(metrics, snapshot)}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={3}>Total das métricas coletadas</th>
                    <th>{sumMetric(rows, 'reach')}</th>
                    <th>{sumMetric(rows, 'likes')}</th>
                    <th>{sumMetric(rows, 'comments')}</th>
                    <th>{sumMetric(rows, 'shares')}</th>
                    <th>{sumMetric(rows, 'saves')}</th>
                    <th>—</th>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          <p className="hint insights-footnote">“—” significa que a métrica não foi retornada ou não se aplica ao tipo de mídia. Stories podem expirar antes de uma coleta; os estados missed e insufficient_audience são exibidos sem estimar números. Os totais somam somente valores numéricos efetivamente coletados.</p>
        </section>
      </div>
    </main>
  );
}
