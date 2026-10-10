# Autopilot MVP

MVP do Autopilot: IA para cuidar da presença digital de empresas.

## Stack
- Next.js 16 (App Router, Turbopack) + React 19 + TypeScript
- Supabase (Postgres + Auth + RLS) via `@supabase/ssr`
- Zod (validação dos formulários do Brand Brain e da saída da IA)
- Camada de IA multi-provider (`lib/ai`): AI Router + providers Anthropic (`@anthropic-ai/sdk`),
  OpenAI e Google (REST via `fetch`, sem SDK extra) — ver **Camada de IA**
- Vitest (testes unitários e de integração)

## Rodar
```bash
npm install
cp .env.example .env.local   # preencha com as chaves do Supabase e SITE_URL
npm run dev
```

O Supabase é obrigatório: sem ele, as rotas protegidas respondem 503 (falha fechada).

## Scripts
| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor de desenvolvimento |
| `npm run build` | Build de produção |
| `npm run lint` | ESLint (flat config, `eslint-config-next`) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Testes unitários (sem rede) |
| `npm run test:integration` | Testes contra o Supabase real e o app rodando (ver **Testes**) |

## Variáveis de ambiente
| Nome | Onde | Descrição |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | browser + servidor | URL do projeto Supabase |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | browser + servidor | Publishable key (nunca a secret/service_role) |
| `SITE_URL` | servidor | Origem pública do app, usada nos links de email. Obrigatória em produção |
| `ANTHROPIC_API_KEY` | servidor | Opcional. Habilita o provider Anthropic (Claude) no AI Router |
| `OPENAI_API_KEY` | servidor | Opcional. Habilita o provider OpenAI no AI Router |
| `GOOGLE_GENERATIVE_AI_API_KEY` | servidor | Opcional. Habilita o provider Google (Gemini) no AI Router |
| `AI_PROVIDER_ORDER` | servidor | Opcional. Preferência global de providers, ex.: `anthropic,openai,google` |
| `BRAND_ANALYSIS_MODEL` | servidor | Opcional. Fixa o primeiro modelo do Brand Brain (precisa estar em `lib/ai/models.ts`) |
| `SUPABASE_SECRET_KEY` | servidor | Só para gravar `ai_generations` (`lib/supabase/admin.ts`, server-only). Sem ela, o custo vai apenas para o log |
| `META_INSTAGRAM_APP_ID`, `META_INSTAGRAM_APP_SECRET`, `SOCIAL_TOKEN_ENCRYPTION_KEY` | servidor | Publishing Engine (ver `.env.example`) |
| `SCHEDULER_SECRET` | servidor | Agendador: segredo do endpoint interno, o mesmo do Vault do Supabase (32+ caracteres) |

Nenhuma chave de IA é obrigatória: o app sobe sem elas, e um provider sem chave é tratado como
indisponível pelo Router. Sem nenhuma, "Preencher com IA" responde "não disponível neste ambiente" e o
modo manual segue normal. Chaves de IA nunca usam o prefixo `NEXT_PUBLIC_`.

A secret/service role key só é usada em `lib/supabase/admin.ts` (`server-only`) para gravar
`ai_generations`. Todo o resto — inclusive o Brand Brain — roda como o usuário, sob RLS.

## Estrutura
```
app/
  (marketing)/          landing (pública)
  (auth)/               /login, /signup, /forgot-password, /reset-password + Server Actions
  auth/                 route handlers: /auth/callback (PKCE), /auth/confirm (token_hash), /auth/signout
  onboarding/           criação da primeira organização
  (app)/                dashboard, marca, estratégia, conteúdos, calendário, configurações (exigem organização)
  api/                  /api/brand/analysis, /api/strategy/generate, /api/content/generate e
                        /api/content/regenerate (NDJSON com progresso)
components/
  app/                  componentes da área logada
  auth/, onboarding/    formulários (useActionState)
  brand/                formulário do Brand Brain, listas, cores, serviços
  strategy/             geração (progresso), rascunho editável, visualização da estratégia
  content/              geração da semana (progresso), card com edição/exclusão/regeneração
  settings/             formulário da frequência semanal
lib/
  auth/                 sessão (getUser), redirect seguro, rotas públicas, validação, erros
  organization/         organização atual, repositório (RLS), validação do onboarding, roles
  account/deletion.ts   regra de owner único para a futura exclusão de conta
  brand/                Brand Brain: tipos, validação (Zod), limites, repositório (RLS),
                        Brand Context (context.ts) e getBrandContext() (server.ts)
  brand/analysis.ts     "Preencher com IA": entrada, orquestração, erros amigáveis (sem React)
  brand/extraction/     BrandExtraction: schema (Zod), prompt, chamada via AI Router, validação
  strategy/             Strategy Engine: prompt, schema, validação, prontidão do Brand Brain, repositório (RLS),
                        estratégia ativa (server.ts)
  settings/             frequência semanal: limites, parser, validação, repositório (RLS)
  content/              Content Engine: planejador, prompt, schema, validação (claims, repetição),
                        repositório (RLS), insumos (inputs.ts)
  research/             CompanyResearch: segurança de URL (SSRF), fetch seguro, HTML → texto, páginas
  ai/                   camada de IA: tarefas, catálogo de modelos, AI Router, AIService (fallback),
                        providers (anthropic/openai/google), medição de gerações (custo), limite por
                        organização (limiter.ts); tipos do Brand Context
  supabase/             clients server/browser, env e refresh de sessão do proxy
types/database.ts       tipos gerados do schema real (`supabase gen types`) — não editar à mão
types/domain.ts         uniões literais dos CHECK constraints (role, status, type…)
supabase/migrations/    schema multi-tenant + RLS
tests/unit, tests/integration
proxy.ts                refresh de sessão e proteção de rotas (Next 16: antigo middleware)
```

## Autenticação (Fase 3)

Fluxo: **cadastro → confirmação de email → login → sessão → organização atual → dashboard**.

- **Clients:** browser (`lib/supabase/client.ts`), servidor (`lib/supabase/server.ts`) e proxy
  (`lib/supabase/proxy.ts`), todos com a publishable key; o RLS sempre se aplica.
- **Proxy:** renova a sessão e manda quem não tem sessão para `/login?next=<rota original>`.
  Públicas: `/`, `/login`, `/signup`, `/forgot-password` e `/auth/*`. O resto exige sessão.
- **Autorização:** o proxy usa `getClaims()` (rápido, verificação local do JWT). Layouts, páginas e
  Server Actions usam `requireUser()` → `getUser()`, que consulta o servidor de Auth e rejeita sessões
  encerradas. Com chaves assimétricas (ES256), só `getClaims()` aceitaria um token copiado antes do
  logout até ele expirar (validado nos testes).
- **`next`:** passa sempre por `safeNextPath()`. Só caminhos internos; rejeita URLs absolutas, `//`,
  `\`, caracteres de controle e rotas de auth, inclusive depois da normalização de `.`/`..`.
- **Callbacks:** `/auth/callback?code=` (PKCE, templates padrão do Supabase) e
  `/auth/confirm?token_hash=&type=` (funciona mesmo abrindo o link em outro dispositivo).
- **Logout:** `POST /auth/signout` (só mesma origem) revoga a sessão no Supabase e limpa os cookies.
- **Recuperação de senha:** `/forgot-password` → email do Supabase → `/auth/callback?next=/reset-password`
  → nova senha. A resposta não revela se o email tem conta. Trocar a senha encerra as outras sessões
  do usuário (comportamento do Supabase, validado).
- **Email já cadastrado:** o cadastro avisa que a conta já existe (decisão de produto; o Supabase não
  envia email nesse caso). Conta ainda não confirmada recebe o link de confirmação de novo.
- **Profile:** criado pelo trigger `on_auth_user_created` com o nome informado no cadastro.

### Organização atual
`getCurrentOrganization()` / `requireCurrentOrganization()` (`lib/organization/current.ts`), server-side:
usuário verificado → `organization_members` (RLS) → organização + role. O cookie `autopilot_org`
guarda só uma **preferência** para quem tiver várias organizações; ela só vale se o usuário for
membro daquela organização. Sem organização, o usuário vai para `/onboarding`.

### Regras desta fase (migration 0009)
- **Limite:** cada usuário pode ser owner de **uma** organização. A RPC `create_organization`
  recusa a segunda (`organization_limit_reached`, verificação serializada por usuário) e o app
  mostra uma mensagem amigável. Vai mudar quando existir billing.
- **Owner único:** um usuário que é o único owner de uma organização **não pode ser excluído**.
  O trigger em `auth.users` bloqueia a exclusão (inclusive pelo painel), e a camada de serviço
  (`lib/account/deletion.ts` → `assertAccountCanBeDeleted`) lista o que precisa ser resolvido
  antes.
- **Excluir conta** (`/settings` → Excluir conta, `deleteAccountAction`): pede a senha atual
  (conferida com um client descartável, sem mexer na sessão do navegador); exclui, como o usuário
  (RLS de owner), cada organização da qual ele é o único owner, com todos os dados em cascata;
  confere `assertAccountCanBeDeleted`; exclui o usuário com o client admin (`SUPABASE_SECRET_KEY`)
  e limpa os cookies. Participações em organizações de outros donos somem com o profile.
  Não é atômico: se a última etapa falhar, repetir a ação conclui a exclusão.

### Configuração manual no Supabase (painel)
Não é possível alterar pela integração usada no desenvolvimento; configure em
**Authentication → URL Configuration / Emails / Providers**:

1. **Site URL:** `http://localhost:3000` em desenvolvimento; a URL de produção quando existir.
2. **Redirect URLs:** `http://localhost:3000/**` e, depois, `https://<domínio de produção>/**`.
   O Supabase só redireciona para URLs dessa lista (os links usam `/auth/callback?next=...`).
3. **Confirm email:** manter **ligado** (hoje está ligado).
4. **SMTP próprio (recomendado antes de usuários reais):** Authentication → Emails → SMTP Settings →
   ativar *Custom SMTP* com host, porta, usuário, senha e remetente do seu provedor (Resend, Postmark,
   SES…). O SMTP padrão do Supabase só entrega para membros da organização no Supabase e tem limite
   de poucos emails por hora.
5. **Templates de email (recomendado):** em Emails → Templates, cole o HTML versionado em
   `supabase/templates/` e ajuste o assunto:
   - *Confirm signup* → `confirmation.html`, assunto `Confirme seu email no Autopilot`;
   - *Reset password* → `recovery.html`, assunto `Redefina sua senha do Autopilot`.

   Os templates são em português, com a marca do Autopilot, e apontam para
   `{{ .SiteURL }}/auth/confirm?token_hash=...` (funciona mesmo abrindo o link em outro dispositivo ou
   navegador). O template padrão do Supabase usa `{{ .ConfirmationURL }}` (PKCE), que só funciona no
   mesmo navegador do cadastro. O remetente ("Supabase Auth") e o rodapé do Supabase só mudam com
   SMTP próprio (item 4).
6. **Leaked password protection** (alerta do advisor): Authentication → Providers → Email →
   ativar a verificação de senhas vazadas (HaveIBeenPwned), se disponível no seu plano.

## Brand Brain (Fase 4)

Fonte de verdade sobre a empresa, editada em `/brand` e persistida em `organizations`
(nome, segmento, cidade, descrição), `brand_profiles` (1:1) e `services`.

- **Página `/brand`:** carrega tudo no servidor a partir da organização atual. Se o `brand_profile`
  não existir, é criado para owner/admin (`ensureBrandProfile`). Um só formulário salva empresa +
  identidade + persona + objetivos + identidade visual; serviços têm formulários próprios
  (criar, editar, ativar/desativar, excluir). Indicador de alterações não salvas, aviso ao sair da
  página, feedback de sucesso/erro, skeleton ao abrir a URL (`RouteSkeleton`), indicador de navegação
  (`LinkPending`) e estados vazios.
- **Member:** vê tudo em modo leitura; os formulários de escrita não aparecem.
- **Server Actions** (`app/(app)/brand/actions.ts`): sessão (`getUser`) → organização atual resolvida no
  servidor → `canEditBrand(role)` → validação Zod → escrita com o client do usuário (RLS). O
  `organization_id` nunca vem do formulário. Sem service role.
- **Validação:** `lib/brand/validation.ts` (servidor, obrigatória); limites em `lib/brand/limits.ts`
  (usados também pelos inputs). A migration 0010 repete os limites como CHECK no banco, para
  escritas diretas pela Data API.
- **Tipos:** linhas persistidas (`types/database.ts`, via `lib/brand/types.ts`) → domínio
  (`BrandProfile`, `Service`: camelCase, jsonb já interpretado) → contexto de IA
  (`BrandContext` em `lib/ai/types.ts`).
- **Brand Context:** `getBrandContext()` (`lib/brand/server.ts`) monta, para a organização atual,
  organização + brand profile + serviços **ativos** + configurações (autonomia, frequência) +
  completude. Não chama nenhum modelo. Dados ausentes ficam `null`/`[]`, nunca inventados.
  `loadBrandContext(client, orgId)` é a versão testável (RLS: só organizações do usuário).
  Pipeline previsto: Brand Context → Strategy Engine → Content Engine. A prévia do JSON fica no fim
  de `/brand`.

## Preencher com IA (Brand Brain)

Em `/brand`, owners/admins escolhem **✨ Preencher com IA** ou **Preencher manualmente** (o formulário
manual continua igual). Fluxo: site (obrigatório) + Instagram e informações adicionais (opcionais) →
pesquisa → extração pela IA → validação → **revisão editável** → **Aprovar e salvar**. Nada é salvo
antes da aprovação; descartar ou voltar não altera o Brand Brain.

```
INPUT → CompanyResearch (lib/research) → texto bruto → BrandExtraction (lib/brand/extraction)
      → perfil estruturado → validação → revisão (components/brand) → approveBrandSuggestion → banco
```

- **Endpoint:** `POST /api/brand/analysis` (Route Handler; reutilizável pelo app mobile). Mesma ordem
  de verificações das Server Actions: mesma origem → sessão → organização atual resolvida no servidor
  → owner/admin. Responde NDJSON com as etapas (`preparing`, `researching`, `extracting`, `building`,
  `finalizing`) e o resultado, para a UI mostrar progresso. Limite em memória por organização (`lib/ai/limiter.ts`): 1 por
  vez e 5 a cada 15 min (freio de custo, por instância).
- **Pesquisa do site:** página inicial + até 3 páginas do mesmo site escolhidas pelos links (sobre,
  serviços, produtos, contato). Nunca visita login, conta, carrinho, admin nem arquivos. Texto sem
  scripts/estilos/menus, JSON-LD, meta tags, `theme-color`, cores do CSS e candidatos a logo, sem
  dependências (regex + `node:http(s)`). Corpus enviado à IA: até 24 mil caracteres.
- **SSRF (`lib/research/url-safety.ts`, `safe-fetch.ts`):** só `http`/`https`, portas 80/443, sem
  credenciais na URL; bloqueia localhost, nomes internos (`.local`, `.internal`, metadata…), IPs
  privados/loopback/link-local/CGNAT/multicast/reservados, IPv6 ULA/link-local e IPv4 embutido em IPv6
  (mapped, NAT64, 6to4) em qualquer notação. O DNS é resolvido e verificado **no momento da conexão**
  (lookup customizado): um nome público que aponte para IP interno (ou DNS rebinding) é recusado.
  Redirects seguidos manualmente (máx. 3), cada destino revalidado, sem downgrade HTTPS→HTTP.
  Timeout de 8 s por página, máx. 1,5 MB (após descompressão), só HTML.
- **Instagram:** não há integração; o perfil é registrado só como informação do usuário e a revisão
  avisa que o conteúdo não foi acessado.
- **Extração:** o Brand Brain pede a tarefa `brand_analysis` (complexidade `complex`, esforço médio)
  ao AIService com o schema `modelOutputSchema`; o AI Router escolhe o provider/modelo
  (Anthropic `claude-opus-5` primeiro, depois OpenAI e Google como fallback). O Brand Brain não
  importa nenhum provider nem SDK. Cada valor vem com `source` (`website`/`user`/`inferred`), `confidence` e
  `evidence` (trecho literal). O conteúdo do site é tratado como dado, não instrução.
- **Validação anti-alucinação (`validate.ts`):** a evidência precisa existir no texto do site/nas
  notas, senão o valor vira "inferido" com confiança baixa; cidade, nome, serviços, preços,
  diferenciais e palavras proibidas sem evidência verificada são descartados; preço só com trecho que
  contenha o número; inferências ficam com confiança ≤ 0,7; limites do Brand Brain aplicados; dados já
  salvos são mantidos (e mostrados como "valor atual" quando a sugestão difere). Cores e logo vêm do
  HTML, não do modelo.
- **Revisão:** cada campo mostra a origem (site, você, sugerido pela IA, já cadastrado) e confiança
  baixa; tudo é editável; serviços podem ser desmarcados. **Aprovar e salvar** chama
  `approveBrandSuggestion`, que usa a mesma validação (`parseBrandBrainForm` + schema de serviços) e
  os mesmos repositórios (RLS) do modo manual, sem duplicar serviços já cadastrados.
- **Custo:** cada chamada a um provider (inclusive as que falharam antes de um fallback) gera um
  registro (`lib/ai/generations.ts`: tarefa, provider, modelo, tokens, custo estimado, duração,
  sucesso/erro, usuário), enviado ao log estruturado (`[ai] generation`) e à tabela
  `ai_generations` (`lib/ai/generations-store.ts`) quando `SUPABASE_SECRET_KEY` está configurada.
  Falhar ao registrar nunca quebra a análise. As features só conhecem a interface
  `GenerationRecorder`, nunca SQL.

## Strategy Engine (Fase 5)

Transforma o Brand Brain na estratégia de conteúdo que o Autopilot segue: **objetivo**, **posicionamento**,
**3 a 5 pilares** (descrição, percentual, ideias de temas e serviços que cada um divulga) e o **papel de cada
formato** (post, story, reel) para um ciclo de 4 semanas. Página `/strategy`.

```
Brand Context → prontidão → AI Router (marketing_strategy) → validação → rascunho → revisão/edição → ativação
```

- **Prontidão (`lib/strategy/readiness.ts`):** sem saber o que a empresa faz (descrição ou contexto) e para
  quem (público ou persona), a geração é recusada (`409 incomplete_brand`) e a UI aponta o que falta. Serviços,
  objetivos, tom de voz e diferenciais são recomendados, não obrigatórios.
- **Endpoint:** `POST /api/strategy/generate` (NDJSON: `preparing`, `planning`, `validating`, `saving`).
  Verificações: mesma origem → sessão → organização atual resolvida no servidor → owner/admin → prontidão →
  provider disponível → limite por organização (1 por vez, 5 a cada 15 min). O corpo é ignorado: tudo vem do
  Brand Brain, lido como o usuário (RLS). Cancelar a geração antes do fim não salva nada.
- **IA:** tarefa `marketing_strategy` (complexidade `complex`, esforço médio) pelo AIService; a estratégia não
  importa provider nem SDK. O Brand Context vai no prompt como dado (`<brand_context>`), sem ids nem identidade
  visual. Cada tentativa vira um registro em `ai_generations` (`feature: strategy_generation`).
- **Validação (`lib/strategy/validate.ts`):** limites de tamanho; pilares duplicados descartados e no máximo 5
  (menos de 3 utilizáveis = resposta inválida); percentuais normalizados para inteiros que somam 100; serviços
  só se forem **serviços ativos** do Brand Brain (comparação sem acento/caixa; o resto é removido com aviso);
  pilares, temas e frases com **palavras proibidas** são removidos; a participação de cada formato vem da
  frequência semanal configurada, nunca do modelo. Avisos da IA e da validação ficam em `generation_meta`.
- **Ciclo de vida:** a geração salva um **rascunho** (o rascunho anterior vai para o histórico). O
  owner/admin revisa e edita (objetivo, resumo, pilares, temas, serviços, papel dos formatos) e **ativa**; a
  estratégia ativa anterior é arquivada na mesma transação. Estratégia ativa não é editada: mudar significa
  gerar/editar uma nova versão. Members só leem. O dashboard mostra a estratégia ativa, e
  `getCurrentStrategy()` (`lib/strategy/server.ts`) é o que a Content Engine vai consumir.
- **Server Actions** (`app/(app)/strategy/actions.ts`): sessão → organização atual → `canManageStrategy` →
  validação (`lib/strategy/validation.ts`: 3 a 5 pilares, percentuais inteiros somando 100, limites) → escrita
  com o client do usuário. O `strategy_id` do formulário só é usado junto com a organização do servidor.

### content_strategies (0013)
- Só owners/admins criam e alteram (members mantêm `SELECT`).
- `version` é atribuída pelo banco (trigger, serializada por organização): o valor enviado pelo cliente é ignorado.
- Ciclo de vida (trigger, para escritas de usuário): estratégia nova nasce `draft`; só rascunho é editado ou
  ativado; `active` só pode ir para `archived` sem mudar o conteúdo; `archived` é final.
- `public.activate_content_strategy(id)` (SECURITY INVOKER, respeita RLS): arquiva a ativa e ativa o rascunho
  numa transação. Estratégia de outra organização ou de quem é member responde "não encontrada".
- CHECKs de tamanho em objetivo, resumo, pilares (≤ 8, ≤ 16 KB), formatos, frequência, `generation_meta` e
  período (≤ 92 dias). Os limites do app (`lib/strategy/constants.ts`) são iguais ou mais rígidos.

## Configurações (Fase 6, etapa 1)

`/settings` edita a **frequência semanal** da organização — posts, stories e reels por semana — em
`organization_settings.posting_frequency`. É o que a Content Engine usa para planejar cada semana (a
estratégia guarda só uma cópia de referência do momento em que foi criada).

- **Limites:** posts 0–7, stories 0–14, reels 0–7, pelo menos 1 conteúdo por semana
  (`lib/settings/frequency.ts`). A migration 0014 repete os mesmos limites como CHECK (chaves exatas,
  inteiros JSON), então uma escrita direta pela Data API também é recusada.
- **Server Action** (`app/(app)/settings/actions.ts`): sessão → organização atual → `canManageSettings`
  (owner/admin) → validação Zod → escrita com o client do usuário (RLS 0004). Members veem os valores em
  modo leitura. Página com valores atuais, skeleton ao abrir a URL, indicador de navegação, erro de leitura, "Salvando…",
  mensagens de sucesso/erro e aviso de alterações não salvas.
- Nesta etapa não há outras configurações (o nível de autonomia saiu da tela: publicação automática
  não existe ainda).

## Content Engine (Fase 6, etapa 2)

Transforma a **estratégia ativa** num plano concreto de conteúdo. Página `/content`.

```
Brand Brain + estratégia ativa + frequência + histórico
  → planejador (código)  → AI Router (content_planning, structured output + Zod)
  → validação própria    → rascunhos (content_items, status draft)
```

- **Planejador determinístico (`lib/content/plan.ts`)** — a IA não decide a distribuição:
  - **janela:** a próxima semana do ciclo da estratégia ainda não planejada (de hoje, ou do dia seguinte
    ao último conteúdo planejado da estratégia; nunca além do fim do ciclo; última semana proporcional);
  - **formatos:** exatamente a frequência configurada em `/settings`;
  - **pilares:** os percentuais da estratégia sobre o **ciclo inteiro** — cada geração compensa o que as
    anteriores já produziram (e, em segundo plano, equilibra pilares dentro de cada formato); em 4 semanas
    cada pilar fica a no máximo 1 conteúdo da meta;
  - **datas:** cada formato espalhado pela semana; **sugestões:** temas do pilar e serviços ativos do pilar,
    os menos usados no ciclo primeiro.
- **IA:** tarefa `content_planning` (complex, esforço baixo). Os slots vão em grupos de até 5 por
  chamada, em paralelo (cada chamada fica bem abaixo do timeout do provider); se um grupo falha, os outros
  são salvos e o usuário é avisado. O prompt recebe Brand Brain, estratégia, histórico recente (40) e os
  slots como dado (`<brand_context>`, `<strategy>`, `<history>`, `<slots>`). `ai_generations` registra
  `feature: content_generation` / `content_regeneration`.
- **Cada conteúdo:** formato, pilar, tema, objetivo (alcance, engajamento, autoridade, conversão,
  relacionamento), serviço relacionado (opcional), ideia/conceito, título/gancho, legenda (post, reel),
  roteiro (telas do story, cenas do reel), CTA, direção visual, data planejada e status `draft`.
- **Validação (`lib/content/validate.ts`)**, nunca confia no modelo: um conteúdo por slot, com formato,
  pilar e data do plano; limites de tamanho; textos obrigatórios por formato; **palavras proibidas**
  (no título/tema descartam o conteúdo; no resto, a frase sai); **serviços** só ativos do Brand Brain
  (inativo ou inventado perde o vínculo, com aviso); **repetição** (`dedupe.ts`: similaridade de
  palavras de título/tema contra o histórico da organização e contra o próprio lote).
- **Informação comercial (`lib/content/claims.ts`):** preços (só os dos serviços ativos), promoções,
  descontos e gratuidades, horários e dias de atendimento, endereço/CEP, telefone/site/e-mail/@, resultados
  e números (%, "mais de N clientes", anos de experiência, antes e depois), garantias e serviços inativos
  só passam se o Brand Brain disser o mesmo. Caso contrário a frase é removida (com aviso no conteúdo);
  no título/tema, o conteúdo é descartado.
- **Endpoints:** `POST /api/content/generate` (próxima semana) e `POST /api/content/regenerate`
  (`{"contentId"}`: reescreve um rascunho no mesmo slot; a nova versão precisa ser diferente). NDJSON:
  `preparing`, `writing`, `validating`, `saving`. Verificações: mesma origem → sessão → organização atual
  → role → Brand Brain pronto → estratégia ativa → semana a planejar (`409 cycle_complete`) → provider
  disponível → limite por organização (geração: 1 por vez, 5/15 min; regeneração: 20/15 min). Regenerar
  só vale para rascunho da estratégia ativa da organização atual (`409 not_regenerable`).
- **Server Actions** (`app/(app)/content/actions.ts`): editar e excluir rascunho. Sessão → organização →
  role → o rascunho precisa ser **desta** organização e estar em `draft` → validação (pilar da estratégia
  ativa, serviço ativo, textos do formato, limites) → escrita com o client do usuário.
- **Roles:** gerar, editar, regenerar, mudar a data e excluir **rascunhos** é trabalho de qualquer membro
  (RLS 0007); aprovar e reabrir para revisão é de owner/admin (ver "Revisão, aprovação e calendário"). Nada é
  publicado.
- **UI `/content`:** gerador com a próxima janela e as contagens por formato, resumo do ciclo (pilar:
  realizado × meta; formatos), conteúdos agrupados por semana com formato, pilar, objetivo, serviço,
  status, avisos da validação, edição inline, regenerar e excluir. O dashboard mostra a frequência
  configurada e os próximos rascunhos (o conteúdo provisório `lib/ai/engine.ts` foi removido).

### content_items (0015)
- Novas colunas: `objective` (CHECK nos 5 valores), `concept`, `script`, `service_id` (FK composta
  `(service_id, organization_id)` → `services`: nunca aponta para serviço de outra organização; `on delete
  set null`) e `planned_date` (o dia planejado; `scheduled_at` fica para o futuro agendador).
- CHECKs de tamanho: título 1–200, tema ≤ 200, pilar ≤ 60, conceito ≤ 1000, legenda ≤ 2200, roteiro ≤ 4000,
  CTA ≤ 300, direção visual ≤ 1000, `content_hash` hexadecimal, `generation_meta` ≤ 8 KB. Os limites do app
  (`lib/content/constants.ts`) são iguais ou mais rígidos.
- Ciclo de vida (trigger `private.enforce_content_lifecycle`, escritas de usuário): todo conteúdo novo
  nasce `draft`, inclusive de owner; usuário nunca publica (entrar em `published` ou gravar `published_at`
  é do backend/publicador, via service role). `UPDATE (published_at)` também foi revogado de `authenticated`.

## Revisão, aprovação e calendário (Fase 6, etapa 3)

Fluxo: **IA → rascunho → revisão → edição/regeneração → aprovação**. Nada é agendado nem publicado.

- **Regras (`lib/content/review.ts`):** todo conteúdo nasce `draft`; qualquer membro vê, edita, regenera, muda a
  data e exclui rascunhos; só owner/admin aprovam (`canApproveContent`). Para aprovar, o rascunho precisa
  de título, textos do formato, pilar, objetivo e data (`approvalBlockers`). Conteúdo aprovado não é
  editado, regenerado, movido nem excluído: um owner/admin o **reabre para revisão** (volta a `draft`, a
  aprovação é limpa e a versão aprovada fica no histórico) e depois aprova de novo.
- **`/content`:** abas Todos / Para revisar / Aprovados (`?status=review|approved`), cada conteúdo com
  formato, data, pilar, objetivo, serviço, título, roteiro/legenda, CTA, avisos da validação e status;
  editar, salvar, regenerar, excluir e **Aprovar** (diálogo de confirmação com o resumo e o que muda).
  Aprovado mostra quem aprovou e quando, e "Reabrir para revisão" (também com confirmação). Cada conteúdo
  tem o **histórico** (gerado, editado — com os campos —, regenerado, data alterada, aprovado, reaberto) e,
  quando houve edição manual, o texto original da IA.
- **Aprovação sem corrida:** o formulário leva o `updated_at` visto na página; se o rascunho mudou desde
  então (edição, regeneração, nova data ou outra aprovação), a aprovação é recusada e pede nova revisão.
- **`/calendar`:** mês / semana / dia (`?view=&date=`, semana de domingo a sábado), filtros de formato, pilar
  e status (`lib/calendar/view.ts`), conteúdos sem data numa lista à parte. Rascunhos mudam de data
  arrastando para outro dia (atualização otimista, desfeita se o servidor recusar) ou pelo formulário do
  cartão (funciona sem JavaScript). A data é validada no servidor: dia real, de hoje até um ano à frente.
  No celular a visão de mês vira uma agenda por dia. O calendário não aprova nem publica nada.
- **Server Actions:** `approveContentAction` / `reopenContentAction` (`app/(app)/content/actions.ts`) e
  `rescheduleContentAction` (`app/(app)/calendar/actions.ts`): sessão → organização → role → conteúdo
  **desta** organização no status certo → validação → escrita só do status (aprovar/reabrir) ou da data.
  Nenhum campo de status/aprovação/organização vem do formulário.

### Histórico e conteúdo aprovado congelado (0016)
- `content_item_versions`: uma linha por mudança relevante (`generated`, `created`, `edited`, `regenerated`,
  `rescheduled`, `approved`, `reopened`), com quem fez, os campos alterados e um snapshot do conteúdo.
  Escrita **só** pelo trigger `private.record_content_version` (security definer); `authenticated` tem apenas
  `SELECT`, e a RLS mostra o histórico aos membros da organização.
- Trigger `private.enforce_content_frozen`: em `approved`/`scheduled`/`published`, escritas de usuário não
  mudam as colunas de conteúdo (nem pilar, data, serviço, estratégia, hash ou `generation_meta`); só o
  status. Ações referenciais (serviço/estratégia apagados zerando o vínculo) passam.

### Aprovado não é excluído (0017)
- Trigger `private.prevent_approved_content_delete`: usuário não exclui conteúdo aprovado (erro controlado
  `23514`, hint `content_approved_not_deletable`); reabrir para revisão primeiro. Apagar a organização
  continua removendo tudo (cascata).

## Creative Engine (Fase 7, etapa 1)

Conteúdo → briefing visual → imagem real → Storage → versões → revisão → aprovação do criativo →
**Pronto para publicação** (conteúdo aprovado + criativo atual aprovado, com o texto atual). A publicação
está em "Publishing Engine" (Etapa 2).

- **Pipeline** (`lib/creative/service.ts`): planner (código: preset, texto exato do conteúdo para a arte,
  cores e logo do Brand Brain, fallbacks) → briefing (`creative_brief`, pelo AI Router + Zod) → validação
  (cores só da marca; frases que pediriam texto, números ou ofertas na cena são removidas) → prompt da imagem
  montado **pelo código** (sempre "sem texto, sem letras, sem logos" + faixa livre para o texto) → imagem
  (`lib/ai/image`, Images API) → composição no servidor (`compose.tsx`: texto exato com `next/og` + DM Sans,
  logo **real** com `sharp`, JPEG sRGB) → Storage → metadata.
- **Modelos** (`lib/ai/image/models.ts`, conferidos na documentação da OpenAI em 2026-10-02):
  `gpt-image-2.5-flare` (Gerar/Regenerar, qualidade `medium`) e `gpt-image-2.5-sunburst` ("Alta qualidade",
  `high`). Mesma `OPENAI_API_KEY`. Cada chamada (briefing e imagem) vai para `ai_generations`.
- **Formatos** (`presets.ts`): post 1024×1280 (4:5); story 1008×1792 (9:16); reel só capa 9:16. Carrossel não.
- **Texto na arte**: só título e CTA do conteúdo, copiados, depois do guard de afirmações comerciais
  (preço, telefone, endereço, horário, número, promoção, garantia sem respaldo no Brand Brain não entram).
  Emojis e textos longos demais ficam fora (registrado em `fallbacks`).
- **Assíncrono**: `POST /api/creatives` responde 202 e a geração segue em `after()` (prazo 270 s);
  o card consulta `GET /api/creatives/<id>`. Recarregar mostra "Gerando criativo…" (estado no banco).
  Clique duplo: índice único (uma geração por conteúdo) → 409. Geração parada sem resposta vira `timeout`
  após 8 min.
- **Recompor**: a imagem-base (sem texto/logo) fica guardada; quando o título/CTA muda ("Recompor com o
  texto atual") ou a logo do Brand Brain muda ("Recompor com a logo atual"), gera uma nova versão sem nova
  imagem (custo zero). O briefing guarda a logo usada (`logoSource`) para detectar a troca.
- **Revisão** (`app/(app)/content/creative-actions.ts`): "Usar este" (todo membro, salvo trocar uma versão
  aprovada), "Aprovar criativo" e "Retirar aprovação" (owner/admin).

### content_creatives + bucket `creatives` (0018)
- Uma linha por versão (`generating | ready | failed | approved`), `is_current` único por conteúdo, no
  máximo uma `generating` por conteúdo, FK composta para `content_items` (cascata). `storage_path` e
  `base_storage_path` têm CHECK de que pertencem à organização/conteúdo/versão da linha.
- Usuários: `SELECT` (membros) e `UPDATE` só de `is_current`/`status`; o trigger
  `private.enforce_creative_review` decide (aprovar/retirar: owner/admin, carimbo `approved_by/at` pelo
  banco; escolher outra versão rebaixa a anterior e limpa a aprovação dela). Inserir, completar, falhar:
  só o backend (service role). Nenhum usuário apaga versões.
- Storage: bucket **privado** `creatives` (JPEG, 10 MB), caminhos `{org}/{conteúdo}/v{n}-{id}.jpg`
  (+ `-base.jpg`, `-preview.jpg`). Leitura: membros da organização do caminho (URLs assinadas de 1 h,
  criadas com o cliente do usuário). Escrita: só o backend. Excluir um rascunho remove os arquivos dele;
  excluir a conta remove os arquivos das organizações excluídas (objetos do Storage não saem por cascade).

## Publishing Engine (Fase 7, etapa 2)

Conteúdo aprovado + criativo atual aprovado + Instagram conectado → **Publicar agora** → publicação real.
O usuário decide, o Autopilot publica: na hora ou no horário agendado (agendador, retry e renovação de token na
[etapa 3](#agendador-fase-7-etapa-3)). Sem Reels, carrossel, Facebook, TikTok ou LinkedIn.

- **API** (conferida na documentação oficial da Meta em 2026-10-02): *Instagram API with Instagram Login*
  (Business Login for Instagram), host `graph.instagram.com`, versão **v25.0** numa constante
  (`INSTAGRAM_API_VERSION`, válida até 2028-07-29). Não precisa de Página do Facebook.
- **Permissões:** `instagram_business_basic` e `instagram_business_content_publish` (os nomes antigos
  `business_*` deixaram de valer em 27/01/2025); desde a etapa 4.1 o OAuth também pede
  `instagram_business_manage_insights` (opcional para publicar, ver [Insights](#insights-do-instagram-fase-7-etapa-41)). `TEST_INSTAGRAM_ACCOUNT_METRICS=1`
(`tests/live/instagram-account-metrics.live.test.ts`) também é **só leitura** (ver
[Métricas da conta](#métricas-da-conta-fase-7-etapa-43)). `TEST_INSTAGRAM_METRICS=1`
(`tests/live/instagram-metrics.live.test.ts`) também é **só leitura**: a coleta real de um post de feed (ver
[Métricas](#métricas-das-publicações-fase-7-etapa-42)).
- **Contas:** só profissionais (empresa ou criador de conteúdo). Conta pessoal → "Conta não elegível".
- **Formatos:** post de feed (imagem única JPEG, preset 4:5 do Creative Engine) e story (imagem única,
  `media_type=STORIES`, preset 9:16, sem legenda). Reel (o Creative Engine só faz a capa) e carrossel ficam
  bloqueados. A legenda publicada é **exatamente** a aprovada (nenhum CTA é acrescentado); limites do
  Instagram: 2.200 caracteres, 30 hashtags, 20 menções. JPEG até 8 MB, proporção do feed de 4:5 a 1.91:1.
  Todo post vai com `is_ai_generated=true` (o criativo é gerado por IA).
- **Arquitetura (`lib/publishing`):** `types.ts` (contrato `PublishingAdapter`: `authorizeUrl`, `exchangeCode`,
  `verify`, `refresh`, `publish`, `supports`), `adapters/instagram.ts` (o único arquivo que conhece a API da
  Meta), `service.ts` (regras e orquestração, dependências injetadas), `repository.ts` (banco), `crypto.ts`
  (tokens e state), `validation.ts` (limites, checklist, views), `errors.ts` (mensagens), `server.ts` (ambiente).
- **Tokens:** código → token curto (1 h, `POST api.instagram.com/oauth/access_token`) → token longo (60 dias,
  `ig_exchange_token`). Guardado só cifrado (AES-256-GCM, chave derivada de `SOCIAL_TOKEN_ENCRYPTION_KEY`; os
  dados autenticados amarram o texto cifrado à conta e à organização). Nunca no HTML, no client, em JSON, em
  log ou em mensagem de erro (`SecretToken` imprime `[redacted]`). "Verificar" confere a conta e, se o token
  tem 24 h ou mais, renova por mais 60 dias (ação do usuário; não há renovação em background).

### Conexão (OAuth)
`GET /api/social/instagram/connect`: navegação vinda do próprio app → sessão → organização atual (membership
do servidor) → owner/admin → configuração → *state* aleatório num cookie httpOnly, `SameSite=Lax`, assinado
(HMAC), com usuário, organização e validade de 10 min, enviado só ao callback → URL oficial
`https://www.instagram.com/oauth/authorize`.
`GET /api/social/instagram/callback`: o `state` precisa bater com o cookie (uso único), a sessão precisa ser do
**mesmo** usuário e ele precisa **continuar** owner/admin daquela organização (lido como o usuário; nada vem da
URL) → troca do código (sem o `#_`) → `/me` (`user_id`, `username`, `account_type`) → conta salva + token
cifrado → `/settings?instagram=connected`. Cancelado, expirado ou de outro contexto → mensagem em Configurações.

### Publicar agora
`POST /api/publishing/instagram` (`{"contentId"}`): mesma origem → sessão → organização → owner/admin → conteúdo,
criativo atual, conta e publicação existente **desta** organização (RLS) → `checkPublishable()` (aprovado; criativo
atual aprovado e com o texto atual; formato; arquivo; legenda; conta conectada e não expirada) → reserva atômica
(`public.reserve_publication`) → 202. Em segundo plano (`after()`): token decifrado em memória → **URL assinada de
15 min só daquele arquivo** (o bucket continua privado) → container (`POST /<IG_ID>/media`) **salvo antes** de
qualquer outra coisa → `status_code` até `FINISHED` → última conferência do conteúdo/criativo/conta →
`POST /<IG_ID>/media_publish` → `permalink` → `published`. O card acompanha por `GET /api/publishing/<id>`.

- **Idempotência:** uma publicação viva por conteúdo e plataforma (índice único parcial); clique duplo ou
  requisições simultâneas → "Este conteúdo já está sendo publicado". Retry reaproveita a linha e o container
  salvo: se o Instagram diz `PUBLISHED`, nada é publicado de novo (a mídia é recuperada da lista recente da
  conta). Container expirado/erro → novo container. Se a resposta do `media_publish` se perde e não dá para
  consultar o container, a tentativa **não** vira "falhou" (fica "publicando" até a trava expirar em 10 min e a
  próxima tentativa consultar o container) — assim nunca há duas publicações.
- **Erros** (`errors.ts`, códigos da documentação da Meta): conta desconectada, token expirado (190), permissão
  insuficiente (10/2xx), conta não elegível, conta restrita, formato não suportado, criativo inválido, legenda
  inválida, limite de 100 publicações/24 h, Instagram não conseguiu baixar a imagem, erro da Meta, tempo limite,
  publicação já realizada. Token expirado/permissão → a conta vira "Ação necessária".
- **Observabilidade:** `[publishing] publication {…}` por tentativa (plataforma, formato, status, duração,
  tentativas, provider/modelo do criativo, código do erro e números da Meta, container, media id, permalink) e
  `[publishing] account {…}` (conectada, verificada, desconectada). Nunca tokens nem URLs assinadas.
- **UI:** Configurações → **Redes sociais** (Não conectado / Conectado @conta + última verificação + Acessar/Verificar
  + Desconectar / Ação necessária + Reconectar; membros só veem o status). Em `/content`, conteúdo aprovado ganha o
  bloco "Publicar no Instagram": checklist, "Publicar agora" (desabilitado com o motivo), "Publicando…" com as
  etapas, "Publicado no Instagram" (data, conta, "Abrir publicação") ou "Publicação não concluída" + "Tentar
  novamente". Conteúdo publicado não pode mais ser reaberto para revisão.

### Configuração externa (Meta)
1. [developers.facebook.com](https://developers.facebook.com/apps) → criar app do tipo **Business** com o caso de uso
   de Instagram ("Manage messaging & content on Instagram"). Em **Instagram → API setup with Instagram login**
   ficam o *Instagram app ID* e o *Instagram app secret* (`META_INSTAGRAM_APP_ID`, `META_INSTAGRAM_APP_SECRET`).
2. Em **Set up Instagram business login → Business login settings**, cadastrar o redirect URI exato:
   `https://autopilot.hineni.agency/api/social/instagram/callback` (e, se for testar outro domínio, o dele).
   `SITE_URL` precisa ser esse mesmo domínio.
3. Permissões: `instagram_business_basic`, `instagram_business_content_publish` e
   `instagram_business_manage_insights` (precisam estar no caso de uso do app).
4. Conta: Instagram **profissional** (empresa ou criador). Página do Facebook não é necessária.
5. **Desenvolvimento (Standard Access):** só contas com papel no app funcionam — adicionar a conta de teste como
   **Instagram Tester** (papéis do app) e aceitar o convite no Instagram (Configurações → Apps e sites → Convites
   de testador). **Produção (Advanced Access):** para publicar em contas de clientes e ler os Insights delas, o app
   precisa de **App Review** das três permissões e **Business Verification**; nesse momento a Meta também pede as URLs de
   *Deauthorize callback* e *Data deletion request* (ainda não implementadas: ficam para a etapa do App Review).
6. `SOCIAL_TOKEN_ENCRYPTION_KEY`: 32 bytes aleatórios em base64 (ver `.env.example`).

### social_accounts, social_account_tokens, publications (0019)
- `social_accounts`: uma conta por organização e plataforma (`connected | needs_reauth | disconnected`, @, tipo,
  permissões, quem conectou, validade, última verificação, último erro). Membros leem; ninguém escreve pelo client
  (só o backend, depois da checagem de owner/admin). Desconectar apaga o token e mantém a linha (histórico).
- `social_account_tokens`: só o texto cifrado (+ IV, tag, versão da chave, emissão, validade). Sem grant e com RLS
  sem nenhuma policy: só a service role lê. FK composta com a conta e a organização.
- `publications`: uma linha por conteúdo e plataforma (`pending | publishing | published | failed | cancelled`),
  com criativo, conta, container, media id, permalink, @ no momento da publicação, tentativas, erro e trava. FKs
  compostas: conteúdo, criativo e conta da **mesma** organização. Membros leem; só o backend escreve.
- Trigger `private.enforce_publication_rules` (vale também para o backend): começar uma tentativa exige conteúdo
  `approved`, criativo **atual** e aprovado do mesmo conteúdo, conta `connected` e não expirada, formato suportado
  (post/story com o preset certo); `published` é final; só transições válidas.
- `public.reserve_publication(...)` (só service role): reserva atômica numa instrução (`insert … on conflict`
  no índice parcial): cria, retoma uma `failed` (mantendo o container se o criativo e a conta são os mesmos) ou
  assume uma tentativa com trava de mais de 10 min.
- Trigger `private.prevent_published_content_reopen`: conteúdo com publicação `published` não volta para revisão
  (e, como aprovado não é excluído — 0017 —, também não é excluído pelo usuário). `content_items.status` não muda
  ao publicar.

## Agendador (Fase 7, etapa 3)

Conteúdo aprovado + criativo atual aprovado + Instagram conectado → **Agendar** (data e hora no fuso da
organização) → o agendador publica no horário, com o **mesmo** Publishing Engine do "Publicar agora". Retry
automático só para falhas temporárias; o token do Instagram é renovado antes de expirar.

**Regra de ouro:** o agendador só decide *o que precisa acontecer agora*; o Publishing Engine continua decidindo
*como publicar*. Não existe um segundo fluxo de publicação: o worker chama `checkPublishable()` e
`runPublication()` de `lib/publishing/service.ts`.

- **Relógio:** o Supabase. `pg_cron` roda `private.invoke_scheduler()` a cada minuto; se houver algo vencido
  (agendamento, retry, tentativa com trava expirada, token a renovar ou conexão expirada), ele chama
  `POST /api/internal/scheduler` do app via `pg_net`, com `Authorization: Bearer <segredo>`. A URL e o segredo
  ficam no **Supabase Vault** (`autopilot_scheduler_url`, `autopilot_scheduler_secret`), nunca na migration; sem
  eles o job não faz nada. Minutos sem nada a fazer não chamam o app. Escolhemos *pg_cron → pg_net → endpoint
  do app* (e não uma Edge Function) para reaproveitar o Publishing Engine em Node, com as mesmas chaves, sem
  duplicar o adapter nem os segredos. O Vercel Cron (Hobby: 1×/dia) não é usado.
- **Endpoint interno:** sem sessão (está em `PUBLIC_PATHS` do proxy) e sem entrada nenhuma: só o segredo
  (`SCHEDULER_SECRET`, comparado em tempo constante) → 202 e o trabalho segue em segundo plano (`after()`, até
  300 s). Qualquer outra chamada → 401; sem segredo configurado → 503. O que fazer vem sempre do banco (sem URL,
  sem id vindo de fora: nada de SSRF).
- **Worker (`lib/scheduler`):** `lock.ts` (claims atômicos), `worker.ts` (uma rodada), `retry.ts` (política),
  `token-renewal.ts`, `repository.ts`, `validation.ts` (fusos e regras do agendamento), `types.ts` (limites),
  `errors.ts`, `server.ts` (segredo e dependências). A cada rodada:
  1. `public.claim_due_publications()` pega até 5 publicações vencidas (`FOR UPDATE SKIP LOCKED`: cada linha vai
     para **um** worker), cada uma com um **lock token** novo e o criativo atual do conteúdo. Uma que não está
     mais pronta (o trigger recusa) vira `failed` com o motivo, sem travar as outras. Uma agendada com mais de
     **6 h** de atraso vira `failed` (`schedule_missed`) em vez de sair atrasada.
  2. Para cada uma: `checkPublishable()` de novo (aprovado, criativo atual aprovado e com o texto atual, conta,
     formato, legenda) → não pronta: `failed` sem chamar a Meta → pronta: `runPublication()` com a política de
     retry (só para agendadas).
  3. Renovação de tokens.
- **Concorrência:** dois workers ao mesmo tempo nunca publicam o mesmo conteúdo: o claim é atômico, o índice
  único de 0019 continua valendo, e só a tentativa que tem o lock token grava progresso (container, publicado,
  falha, retry). Uma tentativa travada (worker caiu) é assumida depois de 10 min (`recovery`) e confere o
  container salvo antes de criar outro — nunca publica duas vezes. Isso também recupera um "Publicar agora"
  que travou.
- **Retry:** só erros temporários, e só quando o adapter também os marcou como temporários (timeout, erro 5xx
  ou temporário da Meta, imagem não baixada, limite de chamadas do app, container não pronto/expirado). No
  máximo **4 tentativas**: no horário → +2 min → +10 min → +30 min (±20 %). Esgotou → `failed` com o código e a
  mensagem. Permanentes (token, permissão, conta restrita/não elegível, criativo/legenda inválidos, readiness,
  limite de 100 posts/24 h) falham na hora. "Publicar agora" continua sem retry automático (o usuário vê a
  falha e decide).
- **Token:** quando faltam **10 dias** ou menos para expirar (e o token tem 24 h ou mais), o worker usa o mesmo
  `verifyAccount()` do botão "Verificar": confere a conta, renova por mais 60 dias e guarda cifrado com a mesma
  chave. Falha permanente (190, permissão) → `needs_reauth`. Falha temporária → nova tentativa a cada 6 h;
  persistindo a menos de 24 h do vencimento → `needs_reauth`. Conta conectada já vencida → `needs_reauth`.
  Conta em `needs_reauth` não publica: o agendamento falha com "reconecte".
- **Fuso horário:** `organization_settings.timezone` (IANA, padrão `America/Sao_Paulo`, editável em
  Configurações; o banco confere em `pg_timezone_names`). O usuário digita a hora local da organização; o
  servidor converte para o instante (`zonedLocalToUtc`, trata horário de verão) e grava `timestamptz`. Nunca
  depende do fuso do servidor. Agendamento: de 5 min a 90 dias à frente.
- **Rotas:** `POST /api/publishing/schedule` (`{"contentId", "scheduledFor": "YYYY-MM-DDTHH:mm"}`; mesma origem →
  sessão → organização → owner/admin → `checkPublishable()` → horário → `public.schedule_publication`; agenda ou
  muda o horário) e `POST /api/publishing/<id>/cancel` (só antes de começar: `scheduled`, `pending` ou `failed`).
- **UI:** em `/content`, "Agendar"/"Reagendar" ao lado de "Publicar agora"; agendado mostra data e hora no fuso
  da organização, a conta e o formato, com "Alterar horário", "Cancelar agendamento" e "Publicar agora"; retry
  mostra o motivo, a próxima tentativa e "tentativa N de 4"; falha mostra a mensagem. O card acompanha a
  publicação a partir do horário. Reabrir o conteúdo cancela o agendamento. Em `/calendar`, o card mostra
  "Agendado 10:00", "Publicando", "Falhou" e o status vira Agendado/Publicado (o filtro de status usa isso).
  Configurações → Redes sociais: Token válido (expira em N dias) / Renovação necessária / Reautenticação
  necessária, e a última renovação. Configurações → Fuso horário.
- **Observabilidade:** `[publishing] publication {…}` por tentativa (publicação, organização, conta, tentativa,
  origem, duração, resultado, código), `[scheduler] tick {…}` por rodada (pegas, publicadas, falhas, retries,
  não prontas, tokens renovados/falhos/expirados, duração), `[scheduler] renewal {…}` por conta e
  `[scheduler] scheduled/cancelled {…}`. Histórico em `publication_attempts`. Nunca token, segredo, URL
  assinada ou cabeçalho `Authorization`.

### Configuração (uma vez por ambiente)
1. `SCHEDULER_SECRET` no ambiente do app (Vercel → Production): 32+ caracteres aleatórios
   (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`).
2. O mesmo valor e a URL no Vault do Supabase (SQL Editor; não versionar):
   `select vault.create_secret('<segredo>', 'autopilot_scheduler_secret');`
   `select vault.create_secret('https://autopilot.hineni.agency/api/internal/scheduler', 'autopilot_scheduler_url');`
   Para trocar: `vault.update_secret(<id>, '<novo>')` e atualizar a variável na Vercel.
3. Conferir: `select * from cron.job;` (job `autopilot-scheduler`, `* * * * *`) e, depois de algo vencer,
   `select status_code, created from net._http_response order by created desc limit 5;` (202).

### Estados e regras (0020)
- `publications.status`: `scheduled` (aguardando o horário) · `pending` (falha temporária aguardando
  `next_retry_at`) · `publishing` (uma tentativa com `locked_at` + `lock_token`) · `published` (final) · `failed`
  (final para a automação; o usuário tenta de novo ou reagenda) · `cancelled` (final).
- Transições (trigger `private.enforce_publication_rules`, vale também para o backend): nasce `scheduled` ou
  `publishing`; `scheduled → publishing | failed | cancelled` (e novo horário); `pending → scheduled | publishing |
  failed | cancelled`; `publishing → published | failed | pending | cancelled`; `failed → scheduled | publishing |
  pending | cancelled`. Entrar em `scheduled` ou `publishing` confere a prontidão no banco.
- Novas colunas: `publications.next_retry_at`, `publications.lock_token`; `social_accounts.token_refreshed_at`,
  `token_refresh_attempted_at`, `token_refresh_failures`; `organization_settings.timezone`.
- `publication_attempts`: uma linha por tentativa (manual, agendada, retry, recuperação): início, fim, resultado,
  código interno, números do erro da Meta, próxima tentativa. Membros leem; só o backend escreve.
- Funções (só service role): `schedule_publication`, `claim_due_publications`, `claim_token_refresh`;
  `reserve_publication` agora também assume uma agendada ou em retry ("Publicar agora" sem retry automático).
- Trigger `private.cancel_publications_on_reopen`: reabrir conteúdo aprovado cancela o agendamento
  (`content_reopened`).
- Cron: `autopilot-scheduler` (a cada minuto) e `autopilot-cron-cleanup` (apaga o histórico do cron com mais de
  7 dias).
- 0021: `grant update (timezone)` em `organization_settings` para `authenticated` (as colunas editáveis têm grant
  por coluna desde 0004; a RLS continua limitando a owner/admin).
- 0022: `execute` de `private.publication_rule_code` para `service_role` (o claim usa para registrar por que uma
  publicação não estava pronta).

## Insights do Instagram (Fase 7, etapa 4.1)

Preparação para ler o desempenho das publicações: **permissão + detecção + reconexão + spike real**. Ainda não há
coleta, snapshots, `publication_metrics`, analytics da conta, Learning Engine nem tela de Desempenho (etapa 4.2+).
Nada desta etapa publica ou grava métricas.

- **Permissão nova:** `instagram_business_manage_insights`, pedida no **mesmo** OAuth junto com
  `instagram_business_basic` e `instagram_business_content_publish`. Ela é opcional para publicar: uma conexão
  sem ela continua publicando, só fica com "Insights desativados".
- **Fonte única (`lib/publishing/adapters/instagram-catalog.ts`):** versão da API (`INSTAGRAM_API_VERSION`),
  permissões e scope, tipos de mídia (`feed`, `story`; Reels e itens de álbum ficam fora) e o catálogo
  **versionado** de métricas (`INSIGHTS_CATALOG.version`), com o status que a chamada real deu a cada uma
  (`confirmed` / `unavailable` / `unverified`) e a `apiVersion` em que foi conferido. Nenhum outro arquivo
  escreve nome de métrica ou de permissão do Instagram.
- **Leitura (`adapters/instagram.ts` + `adapters/instagram-insights.ts`):** `mediaInsights`, `accountInsights`
  (dias inteiros, `period=day`, `metric_type=total_value`), `accountCounts` (`/me?fields=followers_count,
  follows_count,media_count`) e `recentMedia`; respostas parseadas (`values` e `total_value` com breakdowns) e
  falhas em categorias com mensagem nossa: `missing_permission`, `token_invalid`, `insufficient_audience`,
  `media_unavailable`, `metric_unsupported`, `rate_limited`, `temporary`, `unknown`. Token só no header
  `Authorization`; o erro guarda os números da Meta e, fora do JSON/log, uma mensagem **sanitizada** (sem URL e
  sem nada com cara de token).
- **Regra (`validation.ts`):** `insightsStateOf(conta)` — conectada (token válido, não vencida) **e** com
  `instagram_business_manage_insights` em `social_accounts.permissions` → `enabled`; conectada sem ela →
  `disabled`; não conectada ou com "Ação necessária" → `null` (a conexão vem antes). `canReadInsights()` é o
  que a coleta vai usar. As permissões são as que o OAuth devolveu; elas só mudam numa nova conexão.
- **Reconexão:** Configurações → Redes sociais mostra "Insights ativos" ou "Insights desativados" + "Reconecte o
  Instagram para permitir que o Autopilot analise o desempenho das publicações." + **Reconectar Instagram** (só
  owner/admin; membros veem o status e "Peça a um proprietário ou administrador para reconectar."). O botão é o
  **mesmo** `GET /api/social/instagram/connect` (mesmo state assinado, mesmo callback). No callback a conta é
  atualizada no lugar (`upsert` por organização + plataforma): mesmo `id`, histórico de publicações mantido,
  permissões e validade atualizadas, token novo **cifrado** sobrescrevendo o anterior. Nada de segunda conta.
- **Clientes já conectados:** quem conectou antes desta etapa e não tem a permissão gravada aparece com "Insights
  desativados" até reconectar; publicar e agendar não mudam. (A conta da Hineni já tinha a permissão gravada:
  a Meta a devolveu no OAuth de 2026-10-03 mesmo sem o scope pedir, ver discrepâncias.)

### App Review / Access
- `instagram_business_manage_insights` exige **App Review** para uso com contas de terceiros.
- **Standard Access** (o atual): funciona só com contas que têm papel no app (a conta de teste da Hineni,
  Instagram Tester). Foi assim que o spike rodou.
- **Advanced Access:** necessário para clientes; depende de App Review das três permissões + Business Verification
  (e das URLs de *Deauthorize* / *Data deletion*). Pode correr em paralelo; não bloqueia a 4.1.
- Fora do escopo: Facebook Login, webhook de Story Insights, permissões de comentários e de mensagens.

### Spike real (2026-10-05, v25.0, @hineni.digital, Standard Access)
Teste live **somente leitura** (`tests/live/instagram-insights.live.test.ts`): usa a conta já conectada à
organização, decifra o token em memória, não grava nada no banco (nem "última verificação"), não renova token,
não publica. Uma métrica por requisição (uma métrica inválida derruba a requisição inteira).

```bash
TEST_INSTAGRAM_INSIGHTS=1 TEST_INSTAGRAM_INSIGHTS_ORG=<id da organização> \
  npx vitest run --config vitest.live.config.mts tests/live/instagram-insights.live.test.ts
# opcionais: TEST_INSTAGRAM_INSIGHTS_MEDIA=<media id>, TEST_INSTAGRAM_INSIGHTS_GONE_MEDIA=<ids apagados/expirados>,
#            TEST_INSTAGRAM_INSIGHTS_REPORT=<arquivo.json>
```
Sem `TEST_INSTAGRAM_INSIGHTS=1` o teste é ignorado (nenhuma chamada real). O relatório tem nomes, números,
códigos da Meta e mensagem sanitizada — nunca token, header `Authorization` ou URL. O teste falha se uma métrica
marcada `confirmed` no catálogo parar de responder (drift após mudança de versão).

| Alvo | Confirmadas | Não confirmadas |
|------|-------------|-----------------|
| Mídia de feed (imagem, 12 dias) | `reach`, `views`, `likes`, `comments`, `saved`, `shares`, `total_interactions`, `follows`, `profile_visits`, `profile_activity` (+ breakdown `action_type` aceito); as 10 juntas numa requisição | `reposts` (400, #100: "does not support the metrics: reposts") |
| Story | — | todas (`reach`, `views`, `shares`, `reposts`, `follows`, `profile_visits`, `profile_activity`, `link_clicks`, `replies`, `navigation`): não havia story ativo (duram 24 h) e nada é publicado nesta etapa |
| Conta (`/<IG_ID>/insights`, 7 dias) | `reach`, `views`, `accounts_engaged`, `total_interactions`, `likes`, `comments`, `saves`, `shares`, `replies`, `reposts`, `profile_links_taps`, `follows_and_unfollows` (só por breakdown `follow_type`: FOLLOWER / NON_FOLLOWER, sem total) | — |
| Seguidores (`/me?fields=…`) | `followers_count` (161), `follows_count`, `media_count` → **fonte oficial do snapshot diário** | — |

Erros reproduzidos (sem nada destrutivo):

| Caso | HTTP | Meta | Categoria | Mensagem ao usuário |
|------|------|------|-----------|---------------------|
| Story expirado / mídia que não existe mais | 400 | #100, subcode 33, `IGApiException` ("Unsupported get request. Object … does not exist, cannot be loaded due to missing permissions…") | `media_unavailable` | "A publicação não está mais disponível no Instagram…" |
| ID que nunca existiu | 500 | #2, `OAuthException` ("An unexpected error has occurred") | `temporary` | "O Instagram não respondeu agora…" |
| Métrica que o tipo de mídia não tem (`impressions`, `replies`, `navigation` no feed) | 400 | #100, sem subcode | `metric_unsupported` | "O Instagram não oferece esta métrica…" |
| Permissão ausente (sondado com mensagens, que o app não pede) | 403 | #10, `IGApiException` ("Application does not have permission for this action") | `missing_permission` | "…Reconecte o Instagram e permita a análise de desempenho." |
| Story com audiência insuficiente | — | não reproduzido (sem story ativo); a doc diz #10 "Not enough viewers…" | `insufficient_audience` (pela mensagem) | "Ainda não há visualizações suficientes…" |

**Limitações atuais:** métricas de story ainda não confirmadas na prática; insights de story só existem por 24 h e,
abaixo de 5 visualizações, a Meta responde erro; dados podem atrasar até 48 h; álbuns não têm insights por item;
a permissão só é relida numa nova conexão (a API com Instagram Login não tem endpoint de permissões).

**Discrepâncias documentação × real:** (1) `reposts` é listado para FEED na doc, mas a v25.0 recusa em imagem de
feed; (2) mídia apagada/expirada responde #100/33 (confirmado — era o ponto de baixa confiança), mas um ID que
nunca existiu responde **500 / #2** "erro inesperado", indistinguível de instabilidade: a coleta precisa limitar
retries por mídia; (3) a mesma mensagem do #100/33 diz "missing permissions", então só a categoria (não o texto)
deve ir para a UI; (4) `follows_and_unfollows` não traz total, só o breakdown; (5) o OAuth devolveu
`instagram_business_manage_insights` em `permissions` quando o scope pedia só as duas de publicação (provavelmente
porque o caso de uso do app já a inclui): não dá para supor que o scope pedido = permissões concedidas, por isso a
regra lê sempre o que foi gravado.

## Métricas das publicações (Fase 7, etapa 4.2)

Coleta automática do desempenho de cada publicação, no **mesmo agendador** (sem cron novo). Ainda não há tela de
Desempenho, KPIs nem Learning Engine. As métricas diárias da conta são a [etapa 4.3](#métricas-da-conta-fase-7-etapa-43).

- **Quando nasce:** quando uma publicação vira `published` com `media_id`, um trigger cria a linha em
  `publication_metrics` (estado da coleta, separado de `publications`, que continua final e intocada). Se isso
  falhar, só gera um *warning*: a publicação nunca espera nem quebra por causa da coleta.
- **Checkpoints (`lib/insights/policy.ts`, fonte única):** feed 6 h, 24 h, 72 h, **D7** (principal), D14,
  **D30** (cauda longa); story 2 h, 8 h, 16 h, 22 h. Cada um tem uma janela (feed +3 h, +6 h, +12 h, +24 h, +48 h,
  +72 h; story +1 h, +2 h, +2 h e o 22 h até 23h45 após publicar). Fora da janela o checkpoint vira `missed`: um
  valor lido depois não é o valor naquela idade, então nunca é coletado atrasado. Nenhuma chamada a story depois
  de 23h45.
- **Métricas pedidas:** feed = as 10 `confirmed` do catálogo, numa requisição só (**`reposts` fica fora**: a v25.0
  recusa no feed); story = todas as não `unavailable` (ainda não confirmadas na prática). Se a Meta recusar uma
  métrica, o coletor pede uma por vez (no máximo 10 chamadas) e as recusadas ficam `null` em
  `unsupported_metrics`.
- **Fase de métricas no tick:** depois de publicar e de renovar tokens, com orçamento próprio: até 10 checkpoints
  por tick, 2 em paralelo, nenhuma coleta nova depois de 60 s (o resto volta para a fila sem contar tentativa). Uma
  conta com rate limit ou pausada no tick tem as outras linhas devolvidas. O `invoke_scheduler()` também chama o
  worker quando há métrica devida, lock vencido ou pausa que pode ser retomada.
- **Falhas:** `temporary`/`unknown` (inclui o 500 / #2 de mídia inexistente) → até 3 tentativas no checkpoint
  (+10 min, +30 min; story +5, +15; ±20 %), dentro da janela; esgotou, **só aquele checkpoint** fica `failed` e os
  próximos são tentados normalmente (custo máximo finito: 3 chamadas por checkpoint). `rate_limited` (Meta 4, 17, 32, 613 e
  **80002** — rate limit de uso comercial do Instagram, incluído na 4.3; antes caía em `unknown`) → adiado
  30 min (story 10 min), até 4 vezes, sem contar tentativa. `insufficient_audience` → o checkpoint termina sem
  números e a coleta segue. `metric_unsupported` → nulos (ver acima). `media_unavailable` → **permanente**: a
  coleta termina `failed`, histórico preservado. `missing_permission` / `token_invalid` / conta desconectada ou
  trocada → **pausa** todas as coletas da conta, sem chamar a Meta (token inválido também marca a conta como
  "Ação necessária", como na publicação); a pausa é retomada sozinha quando a conta volta a estar conectada, com a
  permissão, e foi reconectada ou verificada depois da pausa. Nada do texto da Meta é gravado: só a categoria e os
  números (`last_platform_status/code/subcode`).
- **Fim:** todos os checkpoints encerrados → `completed` (algo coletado) ou `expired_uncollected` (nada coletado,
  ex.: story que passou das 24 h, também se estava pausado). `failed` só por condição permanente.
- **Backfill:** `backfill_publication_metrics(limite)` cria as linhas que faltam de publicações antigas com
  `media_id` (sem chamar a Meta); a migration o rodou uma vez (havia 0 publicações). O worker fecha sem chamada o
  que já passou dos checkpoints (story > 24 h e feed > D30 → `expired_uncollected`) e coleta o resto dentro do
  orçamento por tick — nunca milhares de chamadas de uma vez.
- **Conta:** reconectar a **mesma** conta atualiza a linha existente (mesmo `id`, coletas pausadas retomam). Outra
  conta do Instagram é **recusada** (`account_mismatch`; no banco, `external_account_id` é imutável): não existe
  troca silenciosa. Um fluxo explícito "Trocar conta" (com confirmação, conta anterior `disconnected`, histórico
  intacto) fica para quando for necessário.

### publication_metrics + publication_metric_snapshots (0023–0025)
- `publication_metrics`: uma linha por publicação — conta e `external_account_id` que publicou, `media_kind`,
  `published_at`, `source` (`publish`/`backfill`), `status` (`active`, `paused`, `completed`,
  `expired_uncollected`, `failed`), `pause_reason`, `checkpoints` (jsonb com o resultado de cada um: status,
  tentativas, adiamentos, erro, quando), `next_checkpoint`/`next_due_at`, contadores, último erro, `locked_at` +
  `lock_token`. Membros leem; só o backend escreve.
- `publication_metric_snapshots`: **append-only** (sem `update` nem `delete` para ninguém; trigger recusa update),
  uma por checkpoint coletado (`unique (publication_metric_id, checkpoint)`), com `api_version`, `catalog_version`,
  `requested_metrics`, `metric_values` (número ou **`null`**, conferido por check; nunca 0 por padrão),
  `unsupported_metrics`, `complete`, `age_seconds` e `values_hash` (SHA-256 do JSON canônico).
- RPCs só do `service_role`: `claim_due_publication_metrics` (`FOR UPDATE SKIP LOCKED`, lock token novo, lock
  vencido > 5 min assumido, retoma pausas, entrega pausadas além do horizonte para fechar),
  `record_publication_metric_checkpoint` (estado + snapshot numa transação, só com o lock token; `false` se o
  lock foi perdido), `backfill_publication_metrics`. 0024: `execute` de `private.is_metric_values` para o
  `service_role` (o check da coluna). 0025: remove a tabela legada da 0003 (nunca usada), com checagem de
  dependências antes do drop.

### Teste live (somente leitura)
`TEST_INSTAGRAM_METRICS=1 TEST_INSTAGRAM_METRICS_SOURCE_ORG=<id da organização> npx vitest run --config
vitest.live.config.mts tests/live/instagram-metrics.live.test.ts` (opcional `TEST_INSTAGRAM_METRICS_MEDIA_ID`).
Lê a conexão da organização (token só em memória, nunca copiado), `GET /me`, `GET /<IG_ID>/media` (último post de
feed), cria a organização isolada "Org A Metrics Live" com a mesma conta **sem token gravado** e uma publicação
apontando para o post real, **trava** a linha antes de envelhecê-la para 6 h (o cron de produção nunca pega um
lock novo), roda o coletor real (`GET /<MEDIA_ID>/insights`, 1 chamada), confere o snapshot e apaga a organização.
Nada é publicado; a organização de origem não muda. Resultado em 2026-10-05 (post de 2026-09-23, v25.0): as 10
métricas vieram com número (`reach` 41, `views` 84, `likes` 9, `comments` 1, `saved` 0, `shares` 1, `follows` 4,
`profile_visits` 5, `profile_activity` 0, `total_interactions` 13), nenhuma recusada.

## Métricas da conta (Fase 7, etapa 4.3)

Snapshot **diário** da conta do Instagram, no **mesmo agendador** (última fase do tick, orçamento próprio, sem cron
novo). Sem tela de Desempenho ainda: só a linha de status em Configurações → Redes sociais ("Métricas da conta:
ativas · última coleta …" ou "Métricas da conta: pausadas — reconecte").

- **Quando:** uma vez por dia, a partir das **06:00 no fuso da organização** (`organization_settings.timezone`,
  nunca o do servidor), convertido para UTC a cada dia (horário de verão incluso: o dia pode ter 23 ou 25 h; nunca
  soma 24 h fixas). Uma conexão nova entra na fila pelas próximas 06:00 locais (trigger); a migration semeou as
  contas existentes do mesmo jeito.
- **Política D-3 (só dado assentado, fill-once):** na execução do dia local **T**:
  1. **Contagens → linha de T-1:** `GET /me?fields=followers_count,follows_count,media_count`. É o valor
     **observado no momento da coleta** (`counts_collected_at`, a manhã seguinte), **não** uma fotografia exata de
     23:59 do `metric_date`. Gravado só pela execução do próprio dia T e uma vez só. Seguidores não têm histórico na
     API: um dia sem coleta fica `null` para sempre.
  2. **Insights → linhas de T-7 a T-3 ainda não assentadas** (normalmente só T-3): uma requisição com as 11 métricas
     `total_value` confirmadas (`reach`, `views`, `accounts_engaged`, `total_interactions`, `likes`, `comments`,
     `saves`, `shares`, `replies`, `reposts`, `profile_links_taps`) e outra com `follows_and_unfollows` +
     `breakdown=follow_type`. A Meta avisa atraso de até 48 h; T-3 lido às 06:00 de T terminou há 54 h. Cada dia é
     lido **uma vez**, marcado `settled` e nunca sobrescrito. Um dia não lido até T-7 (pausa, falhas) fica `null`.

  Custo: cerca de 3 chamadas por conta por dia (11 na primeira execução ou ao voltar de uma pausa).
- **Janela do dia:** `[00:00 do dia, 00:00 do dia seguinte)` no fuso, enviada como `since`/`until` exatos e gravada
  em `insights_since`/`insights_until`. **Sondagem real (2026-10-09, @hineni.digital):** o mesmo dia pedido com a
  janela em BRT, UTC e PT deu valores **diferentes** em 2 de 4 dias (07/10: `reach` BRT 0, UTC 0, PT 1; 05/10:
  BRT 1, PT 2). A Meta respeita o `since`/`until` informado e não arredonda para um "dia Meta"; o `metric_date` é o
  dia civil da organização. (A série temporal sem `metric_type`, que não usamos, fecha os dias às 07:00 UTC =
  meia-noite PT.) Os dados da conta são pequenos (alcance 0–2/dia): a sondagem deve ser repetida com mais volume.
- **`follows_and_unfollows`:** não tem total; só números por `follow_type` (`FOLLOWER` / `NON_FOLLOWER`). O breakdown
  bruto fica **sempre** em `breakdowns` (`{"follows_and_unfollows": {"follow_type": {"FOLLOWER": 0, …}}}`; `{}`
  dentro dele = lido sem chaves, diferente de "não lido"). As colunas `follows`/`unfollows` só são preenchidas quando
  `ACCOUNT_FOLLOWS_BREAKDOWN.semantics` (catálogo) for `confirmed`. **Hoje: `unverified` → `follows` e `unfollows`
  ficam `null`.** No live todos os dias vieram `FOLLOWER 0 / NON_FOLLOWER 0` e os seguidores continuaram em 161
  desde o spike de 05/10 (Δ 0 = soma 0): coerente, mas não prova o significado das chaves. Nunca inventamos um total.
- **Não somar entre dias:** `reach` e `accounts_engaged` diários contam contas **únicas**; a soma de vários dias não é
  o alcance do período (na sondagem, uma janela de 2 dias deu 1, não 2).
- **Nulos:** métrica sem número é `null` (nunca 0) e o motivo vai em `unavailable_metrics`: `not_returned`,
  `metric_unsupported` (a Meta recusou; o coletor pede uma por vez) ou `insufficient_audience`.
- **Falhas (`lib/insights/account-policy.ts`, fonte única):** `temporary`/`unknown` → até 3 tentativas no dia
  (+15 min, +60 min, ±20 %); esgotou, **só a execução do dia** termina (os dias pendentes voltam amanhã dentro da
  janela; as contagens de T-1 ficam `null`). O que já foi lido antes da falha é gravado (nunca relido).
  `rate_limited` (inclui **80002**) → espera o `estimated_time_to_regain_access` do header
  `X-Business-Use-Case-Usage` (entre 5 min e 6 h; 60 min se não vier), sem contar tentativa, até 4 vezes. O
  adapter lê **só o número** do header (minutos → ms em `retryAfterMs`); o header bruto nunca é guardado nem logado,
  e a publicação ignora esse campo. Todas as métricas recusadas → falha da execução (o dia não é assentado com
  nulos). `token_invalid` → pausa e conta marcada "Ação necessária"; `missing_permission`, conta desconectada ou
  vencida → pausa sem chamar a Meta. A pausa é retomada quando a conta é reconectada/verificada com a permissão.
- **Orçamento por tick:** até 5 contas, 2 em paralelo, nada novo depois de 30 s.

### account_metric_collections + account_metric_snapshots (0026)
- `account_metric_collections`: uma linha por conta social (`unique (social_account_id)`, FK composta com a
  organização): `status` (`active`/`paused`), `pause_reason`, `next_due_at`, `run_date` + `run_attempts` +
  `run_deferrals` (execução em curso), `last_run_date`, `last_collected_at`, último erro (categoria e números da
  Meta), `locked_at` + `lock_token`. Membros leem; só o backend escreve.
- `account_metric_snapshots`: uma linha por conta e dia (`unique (social_account_id, metric_date)`), com `timezone`
  (fuso usado no 1º registro), `collected_at`, contagens + `counts_collected_at`, as 11 métricas + `follows` /
  `unfollows`, `insights_since`/`insights_until`, `breakdowns`, `unavailable_metrics`, `api_version`,
  `catalog_version`, `extra` (`follows_semantics` usada), `values_hash` (SHA-256 do JSON canônico dos números e
  breakdowns), `settled` / `settled_at`. **Fill-once** (trigger): identidade, dia, fuso e `collected_at` imutáveis;
  contagens escritas uma vez; insights escritos uma vez e só assentando a linha; depois de `settled` nada muda. Sem
  `delete` para ninguém (somem só por cascade da organização/conta). Trigger confere que `external_account_id` é o
  da conexão. RLS: membros só leem.
- RPCs só do `service_role`: `claim_due_account_metrics` (`SKIP LOCKED`, lock token novo, lock > 5 min assumido,
  retoma pausas após reconexão) e `record_account_metric_run` (estado + linhas numa transação, só com o lock token;
  partes já preenchidas são puladas). `invoke_scheduler()` também chama o worker quando uma conta está devida ou
  uma pausa pode ser retomada. `private.is_unavailable_metrics` / `is_metric_breakdowns` (checks) com `execute`
  para o `service_role`.
- **Retenção:** indefinida enquanto a organização/conta existir.
- **Limitações:** contagens só têm o valor do momento (sem histórico nem backfill); insights com 3 dias de atraso;
  dias perdidos além de T-7 ficam `null`; se o fuso da organização mudar, linhas já criadas mantêm o fuso delas e
  no máximo um dia sai deslocado; `follows`/`unfollows` `null` até a semântica ser confirmada.

### Teste live (somente leitura)
`TEST_INSTAGRAM_ACCOUNT_METRICS=1 TEST_INSTAGRAM_ACCOUNT_METRICS_ORG=<id da organização> npx vitest run --config
vitest.live.config.mts tests/live/instagram-account-metrics.live.test.ts`. Lê a conexão (token só em memória),
`GET /me`, uma requisição combinada de **um dia**, `follows_and_unfollows` com breakdown, a sondagem BRT/UTC/PT,
D-1/D-2/D-3, a coerência informativa (seguidores × FOLLOWER − NON_FOLLOWER desde o spike) e roda o coletor real
sobre um store **em memória**. Nada é gravado no banco, nada é publicado, nenhum token é renovado; o teste confere
que conta, coleta e snapshots da organização não mudaram. Resultado em 2026-10-09 (v25.0): 161 seguidores, 269
seguindo, 6 mídias; as 11 métricas com número em uma requisição; breakdown `FOLLOWER 0 / NON_FOLLOWER 0`; coletor:
11 chamadas, linhas de 02/10 a 06/10 (insights) e 08/10 (contagens); sem drift contra o catálogo.

## Camada de IA (`lib/ai`)

As features pedem uma **tarefa**, nunca um provider:

```ts
ai.generateStructured({ task: 'brand_analysis', complexity: 'complex', schema, system, prompt, context })
```

```
AIService (service.ts)      ponto único de entrada: roteia, chama, valida (Zod), faz fallback e registra
├── Router (router.ts)      política pura e testada: tarefa + complexidade + qualidade + custo + disponibilidade
├── Providers (providers/)  anthropic.ts (SDK oficial) · openai.ts (Responses API) · google.ts (Gemini API)
├── Tasks (tasks.ts)        catálogo de tarefas e complexidade padrão
├── Models (models.ts)      catálogo: tier, preço, capacidades (effort, fallback server-side)
├── Fallback                próxima opção da rota em falhas recuperáveis
└── Generations             um registro por tentativa → log + ai_generations
```

- **Complexidade → tiers:** `simple` → economy/standard, prioriza custo; `standard` →
  standard/advanced, prioriza custo; `complex` → advanced/flagship, prioriza qualidade;
  `critical` → flagship (advanced só se nenhum flagship responder), prioriza qualidade. A requisição
  pode aumentar a complexidade ou exigir um tier mínimo (`minTier`).
- **Disponibilidade:** provider sem chave no ambiente não entra na rota. Nenhum disponível →
  `AIError('no_provider_available')` (o Brand Brain mostra "não disponível neste ambiente").
- **Ordem:** melhor tier primeiro; em "custo", o mais barato; em "qualidade", a preferência de
  providers da tarefa (ou `AI_PROVIDER_ORDER`, padrão anthropic → openai → google). Um modelo por
  provider, no máximo 3 tentativas.
- **Fallback:** `not_configured`, `rate_limited`, `provider_error`, `timeout` e `invalid_output`
  passam para o próximo provider. Recusa (`refused`), resposta truncada e cancelamento do usuário não.
  Todos falharam → `AIError('all_providers_failed')` com as tentativas.
- **Logs:** `[ai] route` (rota planejada), `[ai] fallback`, `[ai] served` (provider/modelo usado) e
  `[ai] generation` (registro completo). Nunca chaves nem conteúdo do prompt.
- **Segurança:** providers, `server.ts` e a leitura das chaves são `server-only`; a chave fica numa
  closure (não é propriedade, não vai para erro, log nem registro); Google recebe a chave em header,
  não na URL; OpenAI com `store: false`.
- **Modelos:** ids conferidos nos adapters oficiais `@ai-sdk/*` e na tabela da Anthropic; preços de
  lista públicos (ver cabeçalho de `models.ts`). Adapters OpenAI e Google seguem o formato de request
  dos adapters oficiais e estão testados com `fetch` falso — ainda precisam de validação com chave real.

## Banco (multi-tenant)
Isolamento por `organization_id` com RLS: `auth.uid() → organization_members → organization_id`.
Helpers `private.is_org_member()` / `private.has_org_role()` ficam num schema não exposto.
Organizações são criadas pela RPC `public.create_organization()`, que também cria a
membership `owner`, o `brand_profile` e as `organization_settings`.

Projeto Supabase: `autopilot` (ref `ghrimesgmtpsrzdwcpwo`, sa-east-1), com 0001–0019 aplicadas.

Deploy: projeto Vercel `autopilot`, ligado ao GitHub (`master` → produção). As funções rodam em `gru1`
(São Paulo, `vercel.json`), perto do banco: cada página faz várias consultas ao Supabase.

### Migrations
Os arquivos seguem o formato do Supabase CLI, `<versão>_<nome>.sql` (regex `^([0-9]+)_(.*)\.sql$`).
A versão de cada arquivo é **exatamente** a registrada em `supabase_migrations.schema_migrations`
no projeto remoto, e o `<nome>` mantém a numeração sequencial (`0001_initial`, `0002_brand`…).
Assim `supabase db push` / `supabase migration list` reconhecem as migrations como já aplicadas.

Ao criar uma migration nova:
- via CLI: `npx supabase migration new 0010_descricao` (gera o timestamp) e `npx supabase db push`;
- via MCP (`apply_migration` com nome `0010_descricao`): depois salvar o arquivo local com a versão
  que o Supabase registrou (`list_migrations`) e conteúdo idêntico ao aplicado.

Nunca renomeie nem edite uma migration já aplicada — corrija com uma migration nova.

### Privilégios padrão (0006)
Objetos novos criados por `postgres` nascem fechados: em `public`, tabelas, sequences e funções só
dão acesso a `postgres`/`service_role`; nenhuma função nova (em qualquer schema, exceto `extensions`)
é executável por `PUBLIC`. Toda migration deve conceder explicitamente o que `authenticated`
precisa e habilitar RLS em toda tabela nova.

### ai_generations (0011)
Observabilidade de IA: uma linha por chamada ao modelo (`organization_id`, `user_id`, `feature`,
`provider`, `model`, `input_tokens` — total, incluindo cache —, `output_tokens`, `estimated_cost` em
USD, `duration_ms`, `status`, `error`, `metadata`, `created_at`). Só o backend grava (service_role);
`authenticated` tem apenas `SELECT`, e a RLS mostra as linhas somente a owners/admins da própria
organização. `anon` não tem acesso. Linhas saem junto com a organização (cascade).
Com o AI Router, cada tentativa de provider é uma linha; `task` (0012) é a tarefa roteada
(ex.: `brand_analysis`) e `feature` a funcionalidade que pediu (ex.: `brand_extraction`).
Complexidade, número da tentativa, rota e fallback ficam em `metadata`.

### Frequência semanal (0014)
`organization_settings.posting_frequency` só aceita `{"posts", "stories", "reels"}` inteiros (posts 0–7,
stories 0–14, reels 0–7, total ≥ 1), verificado por `private.is_valid_posting_frequency` num CHECK. Linhas
fora do formato voltaram ao padrão (3/4/1). Escrita continua só para owner/admin (0004).

### Limites do Brand Brain (0010)
CHECKs de tamanho e formato em `organizations` (segmento, cidade, descrição), `brand_profiles`
(textos, número de itens e tamanho total dos arrays, persona/cores em bytes, logo só `https://`) e
`services.description`. Os limites do app (`lib/brand/limits.ts`) são iguais ou mais rígidos.

### Aprovação de conteúdo (0007/0008)
- `draft` e `review` são estados de trabalho: qualquer member cria, edita e apaga conteúdo neles.
- `approved`, `rejected`, `scheduled` e `published` são decisões de owner/admin; só eles alteram
  ou apagam conteúdo fora dos estados de trabalho.
- `approved_by`/`approved_at` não são graváveis pelo cliente: o trigger
  `private.enforce_content_approval` os preenche com `auth.uid()`/`now()` no momento da aprovação,
  mantém a aprovação em `approved → scheduled → published` e a limpa ao voltar para
  `draft`/`review`/`rejected`.
- `scheduled`/`published` exigem aprovação prévia. Escritas do backend sem usuário
  (service role, ex.: o futuro publicador) são confiáveis e não passam pelo trigger.

Regenerar os tipos após mudar o schema:
```bash
npx supabase gen types typescript --project-id ghrimesgmtpsrzdwcpwo --schema public > types/database.ts
```

## Testes
- `npm test` — unitários: redirect seguro (open redirect), mapa de rotas, validações, seleção da
  organização atual, slug, validação do Brand Brain e de serviços (URLs, cores, preços, listas,
  tamanhos), leitura das linhas do banco, `buildBrandContext` e permissões por role; e, para
  "Preencher com IA" (sem rede nem modelo): SSRF (`url-safety.test.ts`: URLs, DNS, redirects,
  limites) e pesquisa/extração/validação com provider falso atrás do Router (`brand-analysis.test.ts`);
  camada de IA (`ai-router.test.ts`): routing por complexidade, providers sem chave, fallback, erros
  controlados, registros, secrets fora do client e adapters OpenAI/Google/Anthropic com `fetch` falso;
  Strategy Engine (`strategy.test.ts`): prontidão, prompt, validação da resposta (limites, palavras
  proibidas, serviços conhecidos, percentuais), geração com provider falso atrás do Router, erros,
  formulário do rascunho e leitura das linhas.
  Configurações (`settings.test.ts`): validação da frequência, parser, Brand Context e roles.
  Content Engine (`content.test.ts`): janela, formatos pela frequência, distribuição de pilares (semana e
  ciclo de 4 semanas), compensação, sugestões, bloqueio de informação comercial, repetição, validação da
  resposta (slots, formatos, palavras proibidas, serviços, limites), geração e regeneração com provider
  falso atrás do Router (structured output, Zod, grupos paralelos, falha parcial), erros, formulário e linhas.
  Publishing Engine (`publishing.test.ts`): criptografia dos tokens (AAD, chave, adulteração), `SecretToken`, state
  do OAuth (assinatura, nonce, validade), formatos e limites, checklist e mensagens, `checkPublishable`, o adapter do
  Instagram com `fetch` falso (URLs e parâmetros oficiais, ordem container → salvo → status → conferência → publish,
  story, container já publicado não é publicado de novo, container expirado, resposta perdida recuperada ou
  "incerta", erros da Meta mapeados sem vazar a resposta, token fora da URL) e o serviço com store em memória
  (registro, falha + conta para reconectar, conteúdo mudou, tentativa incerta, logs sem token nem URL assinada,
  conectar e verificar com renovação só após 24 h).
  Insights (`insights.test.ts`): catálogo como fonte única (versão, permissões, métricas e status do spike), scope do
  OAuth com `instagram_business_manage_insights`, regra "Insights ativos/desativados" e a mensagem de reconexão,
  conexão sem a permissão continua publicando, parsing (`values`, `total_value`, breakdowns, contagens, lista de
  mídia), categorias de erro com os números reais do spike, mensagem sanitizada e token fora da URL, do erro e do JSON.
  Métricas (`metrics.test.ts`): checkpoints e janelas (sem sobreposição, story até 23h45, horizontes iguais ao SQL),
  `reposts` fora do feed, plano (espera, coleta, `missed`, story/feed antigos `expired_uncollected`), decisão por
  categoria (temporário só encerra o checkpoint, permanente encerra a coleta, pausa, rate limit, jitter), `null` ≠ 0,
  hash canônico, fallback por métrica, coleta ponta a ponta com fakes (falhas em 6 h e 24 h não impedem 72 h–D30;
  mídia que nunca responde = 18 chamadas no total), pausa sem chamar a Meta, lock perdido, logs sem token/URL/mensagem
  e o orçamento por tick (tempo, rate limit, paralelismo).
  Métricas da conta (`account-metrics.test.ts`): `metric_date` e janela em São Paulo, Nova York e Sydney (dias de
  23/25 h, janelas encadeadas sem buraco), plano das 06:00 (antes, depois, já rodou), D-3 (T-7…T-3, nunca T-2/T-1,
  nunca dia assentado), decisões (retry, fim da execução, rate limit com/sem header e limites, 80002 em Insights e
  não na publicação, pausa), leitura só do número do header, janela exata na URL, `null` ≠ 0, breakdown bruto
  (`{}` ≠ não lido, chave ausente → `null`, derivados só se confirmado), métrica recusada pedida sozinha, audiência
  insuficiente, hash, execução ponta a ponta com fakes (dedupe, falha parcial mantém contagens, pausa, token
  ilegível, lock perdido, fuso da organização) e o orçamento por tick.
  Agendador (`scheduler.test.ts`): política de retry (atrasos, variação, limite, temporário × permanente), fusos
  (conversão, horário de verão, formato), regras do agendamento, o worker com store em memória (agendado →
  publicado, retry até publicar, 4ª falha final, permanente falha na hora, não pronto falha sem chamar a Meta,
  "Publicar agora" travado recuperado uma vez, dois workers → uma publicação, tentativa assumida não grava),
  renovação de token (renova, revogado → reconectar, temporário conta e desiste perto do vencimento), segredo do
  endpoint interno e as views (agendado, retry, status do calendário, estado do token).
  Revisão e calendário (`content-review.test.ts`): roles, o que bloqueia a aprovação, exclusão de aprovado,
  limites da data, histórico (IA × edição manual), formulários de aprovação e de data (campos forjados
  ignorados) e o calendário (parâmetros da URL, intervalos de mês/semana/dia, navegação, filtros).
- `npm run test:integration` — contra o Supabase real e o app rodando:
  - `tests/integration/supabase.test.ts`: anon, profile, primeira organização, limite, isolamento
    entre organizações, bypass por `organization_id`, múltiplas organizações e role, owner único e
    revogação de sessão.
  - `tests/integration/app.test.ts`: HTTP de verdade. Os formulários são enviados como um navegador
    sem JavaScript, então as Server Actions reais rodam: login, `next`, onboarding, dashboard com a
    organização, cookie adulterado, recuperação e troca de senha, logout e replay de cookies.
  - `tests/integration/brand.test.ts`: Brand Brain por role (owner/admin editam, member só lê),
    outra organização sem acesso, CRUD e isolamento de serviços, CHECKs do banco e
    `loadBrandContext` (só a organização pedida, só serviços ativos).
  - `tests/integration/brand-app.test.ts`: `/brand` por HTTP: salvar e recarregar, validação no
    servidor, `organization_id` adulterado, serviços, member recusado (inclusive reenviando ações
    capturadas de outra página) e usuário de outra organização.
  - `tests/integration/strategy.test.ts`: regras da 0013 com o Supabase real: versões, ciclo de vida,
    ativação atômica, member só lê, isolamento entre organizações, CHECKs e anon.
  - `tests/integration/strategy-app.test.ts`: `/api/strategy/generate` (origem, sessão, member, Brand Brain
    incompleto) e as Server Actions de `/strategy` por HTTP (validação, salvar, ativar, descartar, member e
    id de outra organização). A geração real só roda com `TEST_STRATEGY_GENERATION=1` e uma chave de IA no app.
  - `tests/integration/content.test.ts`: 0014/0015 com o Supabase real: frequência (owner salva, CHECK,
    member só lê, outra organização), rascunhos ligados à estratégia, nascer `draft`, usuário não publica,
    serviço de outra organização, CHECKs, editar/regenerar/excluir só rascunho, member em rascunhos,
    isolamento e anon.
  - `tests/integration/content-app.test.ts`: `/settings` por HTTP (valores, validação, salvar, member), guardas
    de `/api/content/generate` e `/regenerate` (origem, sessão, Brand Brain, sem estratégia, ciclo completo,
    outra organização, aprovado) e as Server Actions de `/content` (validação, salvar, excluir, member, id
    de outra organização). A geração e a regeneração reais só rodam com `TEST_CONTENT_GENERATION=1` e uma
    chave de IA no app.
  - `tests/integration/content-review.test.ts`: 0016/0017 com o Supabase real: member e owner/admin editam
    rascunhos, member não aprova, owner/admin aprovam (quem/quando pelo banco), aprovação recusada se o
    rascunho mudou, aprovado congelado e não excluível (inclusive escrita direta do owner), reabrir,
    excluir/regenerar/mudar data de rascunho com histórico, dados do calendário e filtros, isolamento,
    histórico só por trigger, aprovador forjado e cascata ao apagar a organização.
  - `tests/integration/review-app.test.ts`: `/content` e `/calendar` por HTTP: campos da revisão,
    confirmação, aprovar/reabrir (owner), member recusado (inclusive com ação capturada da página do owner),
    aprovação obsoleta, id de outra organização, campos forjados, aprovado não editado/excluído, calendário
    por dia com formato e status, filtros, mudar data validada no servidor, member move rascunho, aprovado
    ou rascunho de outra organização recusados.
  - `tests/integration/publishing.test.ts`: 0019 com o Supabase real e o app: membros leem a conexão, outra
    organização não vê nada, usuários nunca escrevem contas/publicações nem leem tokens (nem o owner), token
    cifrado amarrado à conta e à organização, o trigger (conteúdo não aprovado, criativo não aprovado ou não atual,
    conta desconectada/expirada, reel, post como story, organizações misturadas), reservas simultâneas (só uma),
    retry mantendo o container, trava expirada, publicado final e conteúdo não reaberto; por HTTP: origem, anônimo,
    member, outra organização, o que falta, em andamento/já publicado, publicação em segundo plano registrando a
    falha **sem chamar a Meta** e retry, `/settings` (member só vê, sem token no HTML, member não desconecta, owner
    desconecta), JSON sem segredos e o state do OAuth (forjado, de outro site, de outro usuário, cancelado, uso único).
    Insights (4.1): conta sem a permissão → "desativados" para owner e member (e ninguém se dá a permissão pelo
    client), reconexão pelo caminho do callback → mesma conta, uma linha, histórico mantido, token novo cifrado;
    por HTTP, "Insights desativados" + "Reconectar Instagram" só para owner/admin, member sem o botão e sem
    disparar conexão nem "Verificar", e "Insights ativos" depois da reconexão.
    Os testes que exigem o app configurado rodam com valores **fictícios** da Meta no ambiente do `next start`.
  - `tests/integration/metrics.test.ts`: 0023 com o Supabase real e uma Meta **falsa**: publicado → linha de
    métricas (membros leem, outra organização não, usuário não escreve); 1º tick só planeja; checkpoint devido →
    1 chamada → snapshot (0 e `null` distintos, versões, hash; append-only até para o backend; texto recusado);
    checkpoint repetido não duplica; retry temporário; erro permanente; mídia que nunca responde → 3 chamadas e o
    próximo checkpoint segue; token inválido pausa (conta marcada) e reconexão da mesma conta retoma; outra conta
    recusada; dois workers → uma coleta; lock vencido assumido e o antigo não grava; story vencido sem chamada;
    story coletado em 2 h; backfill limitado; o tick do agendador roda a fase de métricas.
  - `tests/integration/account-metrics.test.ts`: 0026 com o Supabase real e uma Meta **falsa**: conexão → coleta
    às próximas 06:00 locais (membros leem, outra organização não, usuário não escreve); 1ª execução → contagens de
    T-1 + insights assentados de T-7…T-3 (0 e `null` distintos, breakdown, fuso, versões, hash); mesmo dia de novo →
    nada; fill-once no banco (sem 2ª escrita, nada depois de `settled`, sem delete, sem escrita de usuário, outra
    conta/organização recusada, texto no breakdown recusado, RPC não sobrescreve); retry temporário mantendo as
    contagens; rate limit 80002; token inválido pausa e reconexão retoma; sem permissão pausa sem chamada; dois
    workers → uma coleta; organizações isoladas; o tick roda a fase; `/settings` mostra "ativas · última coleta" /
    "pausadas — reconecte".
  - `tests/integration/scheduler.test.ts`: 0020 com o Supabase real e uma Meta **falsa** (o store real do
    Publishing Engine, o worker restrito à organização de teste): agendado → worker → publicado com histórico;
    falha temporária → retry → publicado; permanente → falhou; dois/três workers no mesmo instante → uma chamada à
    plataforma; trava expirada assumida com lock token novo; conteúdo sem prontidão bloqueado; reabrir cancela;
    atraso de 6 h → `schedule_missed`; transições recusadas; cancelar; só service role chama as funções; token perto
    do vencimento → renovado; renovação falha → `needs_reauth` e o agendamento não sai; conta vencida; fuso
    horário (válido, inválido, member). Por HTTP: endpoint interno recusa sem o segredo (sem redirecionar para o
    login), "Agendar" (origem, sessão, member, sem conta, horário cedo/longe, agendar, card, cancelar).
  - `tests/integration/brand-analysis-app.test.ts`: "Preencher com IA" por HTTP: origem, sessão,
    member, URLs maliciosas, payload arbitrário, análise sem salvar, aprovação com dados editados,
    recarregar, sem duplicar serviços, `organization_id` adulterado e outra organização. A aprovação
    usa o id da Server Action no build (`.next/server/server-reference-manifest.json`), então o app
    precisa estar servindo o build atual. A análise completa com site e modelo reais só roda com
    `TEST_BRAND_ANALYSIS_URL` definido e ao menos uma chave de IA no app.

Para rodar a integração:
1. Crie duas contas de teste **confirmadas** (Authentication → Users → Add user, com auto confirm).
2. Crie `.env.test.local` (ignorado pelo git) com `TEST_APP_URL`, `TEST_USER_A_*` e `TEST_USER_B_*`
   (modelo no fim de `.env.example`).
3. `npm run build && npx next start -p 3100` e, em outro terminal, `npm run test:integration`.

Os testes criam e apagam as próprias organizações (todas chamadas `Org A …`/`Org B …`); podem rodar
quantas vezes quiser. As contas de teste **não podem ser donas de organizações reais**: se uma delas
for owner de outra organização, os testes param sem apagar nada.

Testes **live** (publicam de verdade; nunca rodam sozinhos): `TEST_INSTAGRAM_PUBLISH=1`
(`tests/live/instagram-publish.live.test.ts`, um post) e `TEST_INSTAGRAM_SCHEDULER=1`
(`tests/live/instagram-scheduler.live.test.ts`, um **story** agendado publicado pelo worker; com
`TEST_INSTAGRAM_SCHEDULER_VIA_CRON=1` espera o cron de produção publicar). A API com Instagram Login não apaga
nem oculta mídia: apague o teste no app (o story some sozinho em 24 h). `TEST_INSTAGRAM_INSIGHTS=1`
(`tests/live/instagram-insights.live.test.ts`) é **só leitura**: o spike de Insights com a conta já conectada (ver
[Insights](#insights-do-instagram-fase-7-etapa-41)).

## Próximo passo
Etapa 4.3 (métricas diárias da conta) implementada, aguardando aprovação. Pendências conhecidas: confirmar as
métricas de story com um story real dentro de 24 h (catálogo ainda `unverified`) e o significado de
`FOLLOWER`/`NON_FOLLOWER` em `follows_and_unfollows` (precisa de um dia com follows reais). Próximo: KPIs e tela de
Desempenho. Depois: vídeo (Reels), carrossel e
outras redes. Antes de abrir para clientes: App Review (Advanced Access) e Business Verification na Meta, com
as URLs de *Deauthorize* e *Data deletion*.
