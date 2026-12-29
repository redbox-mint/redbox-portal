import type {
  ProviderSettings,
  DraftSettings,
  NewConnection,
  NewDeployment,
  GenerationModelConnectionAttributes as Connection,
  GenerationModelDeploymentAttributes as Deployment,
} from '../../model/generation/GenerationModels';

export interface GenerationModelRepository {
  connection(brandId: string, id: string, enabledOnly?: boolean): Promise<Connection | null>;
  provider(brandId: string, key: string): Promise<Connection | null>;
  connections(brandId: string): Promise<Connection[]>;
  createConnection(input: NewConnection, reservation?: string): Promise<Connection>;
  saveConnection(saved: Connection, settings: ProviderSettings, actor: string, claim?: string): Promise<Connection | null>;
  recordHealth(saved: Connection, status: string, checkedAt: string): Promise<void>;
  cancelReservation(saved: Connection, claim: string): Promise<boolean>;
  claimConnection(saved: Connection, claim: string): Promise<Connection | null>;
  releaseConnection(saved: Connection, claim: string): Promise<void>;
  deleteConnection(saved: Connection, claim: string): Promise<boolean>;

  deployment(brandId: string, id: string, publishedOnly?: boolean): Promise<Deployment | null>;
  deployments(
    brandId: string,
    scope?: { key: string } | { connectionId: string } | { published: true }
  ): Promise<Deployment[]>;
  createDeployment(input: NewDeployment): Promise<Deployment>;
  undoCreation(created: Deployment): Promise<void>;
  editDraft(saved: Deployment, draft: DraftSettings): Promise<Deployment | null>;
  publish(saved: Deployment, snapshot: Record<string, unknown>, actor: string): Promise<Deployment | null>;
  retire(saved: Deployment): Promise<Deployment | null>;
  claimDeployment(saved: Deployment): Promise<Deployment | null>;
  releaseDeployment(claimed: Deployment, status: string): Promise<Deployment | null>;
  deleteClaimed(brandId: string, claimed: Deployment[]): Promise<boolean>;
}
