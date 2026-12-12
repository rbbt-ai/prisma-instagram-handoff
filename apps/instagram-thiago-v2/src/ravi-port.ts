import { AppError, EXPANSION_OPERATIONS, ANALYSIS_OPERATIONS, ACCOUNT_ID, API_VERSION, CONNECTION, USERNAME, validateInvocation, numeric, type Invocation, type Json } from './contract.ts';

const remoteErrors: Record<string, [string, boolean]> = {
  PERMISSION_DENIED: ['O contexto não permite esta conexão ou leitura.', false],
  AUTH_MISSING: ['Configure a conexão gerenciada do app.', false],
  AUTH_INVALID: ['A conexão gerenciada tem formato inválido.', false],
  AUTH_DISABLED: ['Conexão gerenciada desativada.', false],
  AUTH_UNAVAILABLE: ['A credencial gerenciada não pôde ser resolvida.', false],
  AUTH_EXPIRED: ['Renove a conexão gerenciada.', false],
  ACCOUNT_MISMATCH: ['A resposta não corresponde à conta autorizada.', false],
  MEDIA_NOT_OWNED: ['Publicação fora da conta autorizada.', false],
  PROVIDER_PERMISSION_DENIED: ['A conexão não permite essa leitura na Meta.', false],
  PROVIDER_REQUEST_FAILED: ['A Meta recusou o recurso ou a métrica solicitada.', false],
  PROVIDER_RESPONSE_INVALID: ['Resposta da Meta fora do formato esperado.', false],
  CHILDREN_CURSOR_STALE: ['A coleção do carrossel mudou. Reinicie media children sem --after.', false],
  PROVIDER_CURSOR_INVALID: ['A Meta não devolveu um cursor seguro.', false],
  RATE_OR_SERVICE_LIMIT: ['A Meta limitou a consulta ou está indisponível.', true],
  TIMEOUT: ['A Meta não respondeu dentro do prazo.', true],
  NETWORK_ERROR: ['A Meta não respondeu à consulta.', true],
  BUDGET_EXCEEDED: ['A consulta atingiu seu limite de tempo ou chamadas.', true],
  NO_POSTS: ['Nenhuma publicação disponível nesta consulta.', false],
  UNSUPPORTED_MEDIA_TYPE: ['Formato ainda não validado nesta versão.', false],
  STORY_UNAVAILABLE: ['Story indisponível: pode ter expirado, sido removido ou estar inacessível. Consulte stories list.', false],
  BROKER_OPERATION_UNAVAILABLE: ['Ative uma versão do broker que anuncie esta operação antes de executá-la.', false],
  BROKER_ADAPTER_UNAVAILABLE: ['O broker instalado ainda não executa consultas Instagram.', false],
  POLICY_UNAVAILABLE: ['A política nativa da ação não pôde ser verificada.', false],
  POLICY_DENIED: ['A política nativa não autoriza esta ação de leitura.', false],
  APPROVAL_REQUIRED: ['A política nativa exige uma aprovação válida para esta leitura.', false],
};
const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

export interface BrokerClient { health(): Promise<Json>; execute(input: Invocation): Promise<Json> }
export type CommandRunner = (args: string[]) => Promise<{ exitCode: number; stdout: string }>;
export const runRavi = async (args: string[], timeoutMs = 65_000): Promise<{ exitCode: number; stdout: string }> => {
  const child = Bun.spawn(['ravi', ...args], { env: process.env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
  try {
    const [stdout, , exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (timedOut) throw new AppError('RAVI_TIMEOUT', 'O comando Ravi excedeu seu limite de execução.', true);
    if (stdout.length > 2_000_000) throw new AppError('RAVI_RESPONSE_INVALID', 'Resposta Ravi excedeu o limite.');
    return { exitCode, stdout };
  } finally { clearTimeout(timer); }
};
export class RaviBrokerClient implements BrokerClient {
  constructor(private run: CommandRunner = runRavi) {}
  async #json(args: string[]): Promise<Json> {
    const r = await this.run([...args, '--json']);
    let value: Json;
    try { value = JSON.parse(r.stdout); } catch { throw new AppError('RAVI_RESPONSE_INVALID', 'O Ravi não devolveu JSON válido.'); }
    if (!isObject(value)) throw new AppError('RAVI_RESPONSE_INVALID', 'O Ravi devolveu um envelope inválido.');
    if (r.exitCode || value.success === false) {
      if (value.error?.code === 'CREDENTIAL_CONNECTION_NOT_FOUND') throw new AppError('AUTH_MISSING', 'Configure a conexão gerenciada do app.');
      const code = value.error?.code;
      if (typeof code === 'string' && Object.hasOwn(remoteErrors, code)) {
        const [message, retryable] = remoteErrors[code]!;
        throw new AppError(code, message, retryable, code === 'APPROVAL_REQUIRED' ? 3 : 1, numeric(value.error?.providerCode) ?? undefined);
      }
      throw new AppError('RAVI_ACTION_DENIED', 'O Ravi não autorizou ou não concluiu a operação solicitada.');
    }
    return value;
  }
  async #identity(): Promise<void> {
    const identity = await this.#json(['context', 'whoami']);
    if (identity.status !== 'active' || !identity.contextId || !identity.agentId) throw new AppError('CONTEXT_REQUIRED', 'Contexto Ravi ativo obrigatório.');
  }
  async #authorized(): Promise<void> {
    await this.#identity();
    for (const args of [['use', 'credential', `instagram:${CONNECTION}`], ['execute', 'instagram', 'read']]) {
      const decision = await this.#json(['context', 'check', ...args]);
      if (decision.allowed !== true) throw new AppError('PERMISSION_DENIED', 'O contexto não permite esta conexão ou leitura.');
    }
  }
  async #connection(): Promise<Json> {
    const response = await this.#json(['credentials', 'connections', 'show', '--provider', 'instagram', '--connection', CONNECTION]);
    const c = response.connection ?? response;
    if (c.provider !== 'instagram' || c.connection !== CONNECTION) throw new AppError('ACCOUNT_MISMATCH', 'O broker retornou outra conexão.');
    if (c.status !== 'active') throw new AppError('AUTH_DISABLED', 'Conexão gerenciada desativada.');
    if (!Array.isArray(c.scopes) || !c.scopes.includes('read')) throw new AppError('PERMISSION_DENIED', 'Conexão sem o escopo de leitura do app.');
    return c;
  }
  async #adapterAvailable(operation?: string): Promise<boolean> {
    const help = await this.run(['credentials', 'instagram-thiago-v2', 'read', '--help']);
    // Only call the proposed extension when the runtime advertises its input.
    // A secretResolved=true response from the existing broker is NOT provider data.
    const available = help.exitCode === 0 && help.stdout.includes('--params-json');
    if (available && operation && (operation.startsWith('stories.') || ([...EXPANSION_OPERATIONS, ...ANALYSIS_OPERATIONS] as readonly string[]).includes(operation)) && !help.stdout.includes(operation)) throw new AppError('BROKER_OPERATION_UNAVAILABLE', 'Ative uma versão do broker que anuncie esta operação antes de executá-la.');
    return available;
  }
  async health(): Promise<Json> {
    await this.#authorized();
    await this.#connection();
    const available = await this.#adapterAvailable();
    return { ready: false, account: USERNAME, connection: `instagram:${CONNECTION}`, configured: true, readOnly: true, externalVerified: false, brokerAdapterAvailable: available,
      nextStep: available ? 'Execute health --remote para validar a identidade na Meta.' : 'Integrar o adaptador Instagram ao broker Ravi antes de habilitar leituras reais.' };
  }
  async execute(input: Invocation): Promise<Json> {
    validateInvocation(input);
    await this.#authorized();
    await this.#connection();
    if (!await this.#adapterAvailable(input.operation)) throw new AppError('BROKER_ADAPTER_UNAVAILABLE', 'O broker instalado ainda não executa consultas Instagram. Integre o adaptador antes de usar esta operação.');
    const response = await this.#json(['credentials', 'instagram-thiago-v2', 'read', '--params-json', JSON.stringify(input)]);
    const result = response.result;
    const p = result?.provenance;
    const start = typeof p?.collectionStartedAt === 'string' ? Date.parse(p.collectionStartedAt) : NaN;
    const end = typeof p?.collectedAt === 'string' ? Date.parse(p.collectedAt) : NaN;
    if (!isObject(result) || Object.keys(result).some(k => !['data', 'provenance'].includes(k)) || !isObject(result.data) || !isObject(p)
      || p.provider !== 'meta' || p.synthetic === true || p.account !== USERNAME || p.accountId !== ACCOUNT_ID || p.apiVersion !== API_VERSION
      || !Number.isFinite(start) || !Number.isFinite(end) || end < start || !Number.isInteger(p.requests) || p.requests < 1 || p.requests > 20
      || p.period !== (input.operation === 'audience.insights' ? 'provider_demographic_timeframe' : input.operation === 'analytics.recent' ? 'media_lifetime_for_publication_window' : ['account.insights', 'audience.followers'].includes(input.operation) ? 'requested_range' : ['post.insights', 'stories.insights'].includes(input.operation) ? 'provider_media_lifetime' : 'current_at_collection')) {
      throw new AppError('BROKER_RESPONSE_INVALID', 'O broker não devolveu dados verificados da conta autorizada.');
    }
    if (['account.insights', 'audience.followers', 'media.recent', 'analytics.recent'].includes(input.operation) && (result.data.range?.since !== input.since || result.data.range?.until !== input.until || result.data.range?.timezone !== 'UTC')) throw new AppError('BROKER_RESPONSE_INVALID', 'O broker devolveu outro intervalo.');
    if (input.operation === 'audience.insights' && (result.data.audience !== (input.audience ?? 'followers') || result.data.breakdown !== (input.breakdown ?? 'country') || result.data.timeframe !== (input.timeframe ?? 'this_month'))) throw new AppError('BROKER_RESPONSE_INVALID', 'O broker devolveu outra consulta demográfica.');
    return { data: result.data, provenance: p };
  }
}
