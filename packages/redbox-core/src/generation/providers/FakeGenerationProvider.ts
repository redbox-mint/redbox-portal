import type {
  GenerationDeploymentConfig,
  GenerationProviderAdapter,
  GenerationProviderCapabilities,
  GenerationProviderConnectionContext,
  GenerationProviderHealth,
  GenerationProviderRequest,
  GenerationProviderResponse,
} from './types.js';

interface DemoSchema {
  type?: string;
  format?: string;
  maxLength?: number;
  enum?: unknown[];
  items?: DemoSchema;
  properties?: Record<string, DemoSchema>;
}
interface DemoFact {
  id?: string;
  content: unknown;
}
interface DemoEvidence {
  projectFacts: DemoFact[];
  reviewedAnswers: Array<{ evidenceId?: string; value: unknown }>;
  approvedKnowledge: DemoFact[];
}

export class FakeGenerationProvider implements GenerationProviderAdapter {
  public readonly adapterId = 'fake';
  private fixtures = new Map<string, string>();

  public registerFixture(key: string, response: unknown): void {
    this.fixtures.set(key, typeof response === 'string' ? response : JSON.stringify(response));
  }

  public clearFixtures(): void {
    this.fixtures.clear();
  }

  public getConfigurationSchema(): Record<string, unknown> {
    return { type: 'object', additionalProperties: false };
  }

  public getSecretSchema(): Record<string, unknown> {
    return { type: 'object', additionalProperties: false };
  }

  public async getCapabilities(_deployment: GenerationDeploymentConfig): Promise<GenerationProviderCapabilities> {
    return { structuredOutput: true, nonStreaming: true, textInput: true, seed: true, zeroDataRetention: true };
  }

  public async healthCheck(
    _connection: GenerationProviderConnectionContext,
    deployment?: GenerationDeploymentConfig
  ): Promise<GenerationProviderHealth> {
    return {
      ok: true,
      capabilities: await this.getCapabilities(deployment ?? { modelId: 'fake' }),
      checkedAt: new Date().toISOString(),
    };
  }

  public async invoke(input: GenerationProviderRequest, signal: AbortSignal): Promise<GenerationProviderResponse> {
    if (signal.aborted) {
      throw new DOMException('Generation request was aborted', 'AbortError');
    }
    const configuredFixture = input.deployment.parameters?.fixtureResponse;
    let content =
      this.fixtures.get(input.correlationId) ??
      this.fixtures.get('default') ??
      (configuredFixture === undefined
        ? undefined
        : typeof configuredFixture === 'string'
          ? configuredFixture
          : JSON.stringify(configuredFixture));
    // Generate demo output only when no fixture was explicitly supplied.
    const schema = input.responseSchema as DemoSchema | undefined;
    const fields = schema?.properties?.answers?.properties;
    if (fields && content === undefined) {
      let facts: DemoFact[] = [];
      try {
        const message = input.messages.find(m => m.content.startsWith('BEGIN UNTRUSTED EVIDENCE'));
        const data = JSON.parse(message!.content.split('\n').slice(1, -1).join('\n')) as DemoEvidence;
        facts = [
          ...data.projectFacts,
          ...data.reviewedAnswers.map(a => ({ id: a.evidenceId, content: a.value })),
          ...data.approvedKnowledge,
        ];
      } catch {
        /* Schema-only demos still have deterministic values. */
      }
      const valueFor = (contract: DemoSchema, allowed: string[]): unknown => {
        const values = facts.filter(f => allowed.includes(f.id ?? '')).map(f => f.content);
        if (contract.enum) return contract.enum[0];
        if (contract.type === 'boolean') return values.find(v => typeof v === 'boolean') ?? false;
        if (contract.format === 'date') return '2026-01-01';
        if (contract.type === 'array') return [valueFor(contract.items ?? { type: 'string' }, allowed)];
        if (contract.type === 'object')
          return Object.fromEntries(
            Object.entries(contract.properties ?? {}).map(([k, v]) => [k, valueFor(v, allowed)])
          );
        return String(values.find(v => typeof v === 'string') ?? 'Synthetic demonstration suggestion').slice(
          0,
          contract.maxLength ?? 200
        );
      };
      content = JSON.stringify({
        answers: Object.fromEntries(
          Object.entries(fields).map(([id, raw]) => {
            const field = raw;
            const allowed = (field.properties?.evidenceIds?.items?.enum ?? []).filter(
              (value): value is string => typeof value === 'string'
            );
            return [
              id,
              {
                value: valueFor(field.properties?.value ?? { type: 'string' }, allowed),
                evidenceIds: allowed.slice(0, 1),
                rationale: 'Deterministic demonstration using the supplied evidence.',
              },
            ];
          })
        ),
      });
    }
    if (content === undefined && (!schema || schema.properties?.answer?.type === 'string')) {
      const answer = 'Synthetic demonstration response';
      content = schema ? JSON.stringify({ answer }) : answer;
    }
    if (content === undefined) {
      throw new Error(`No fake generation fixture registered for ${input.correlationId}`);
    }
    return {
      content,
      requestedModel: input.deployment.modelId,
      actualModel: input.deployment.modelId,
      actualProvider: 'fake',
      finishReason: 'stop',
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    };
  }
}
