import type {
  GenerationProfileAttributes as Profile,
  GenerationProfileVersionAttributes as Version,
  GenerationBindingAttributes as Binding,
} from '../../model/generation/GenerationProfiles';

export type BindingInput = Omit<Binding, 'id' | 'brandId' | 'nameLower' | 'createdAt' | 'updatedAt' | 'enabled'> & {
  enabled?: boolean;
};
type Check = () => Promise<void>;
export interface GenerationProfileRepository {
  referencingModels(brandId: string, ids: string[]): Promise<string[]>;
  usesPublishedModel(brandId: string, modelId: string): Promise<boolean>;
  profile(brandId: string, id: string): Promise<Profile | null>;
  byKey(brandId: string, key: string): Promise<Profile | null>;
  profiles(brandId: string): Promise<Profile[]>;
  version(brandId: string, id: string): Promise<Version | null>;
  versions(brandId: string, profileId?: string): Promise<Version[]>;
  binding(brandId: string, id: string): Promise<Binding | null>;
  enabledBinding(brandId: string, key: string): Promise<Binding | null>;
  bindings(
    brandId: string,
    filter: { profileId: string } | { sourceRecordType: string } | { targetRecordType: string }
  ): Promise<Binding[]>;
  saveBinding(brandId: string, input: BindingInput, publishedId: string, insertOnly?: boolean): Promise<Binding>;
  create(
    brandId: string,
    input: Pick<Profile, 'key' | 'name' | 'description'>,
    definition: Version['definition'],
    actor: string,
    check: Check
  ): Promise<{ profile: Profile; version: Version }>;
  copy(source: Version, actor: string, check: Check): Promise<Version>;
  edit(
    saved: Version,
    definition: Version['definition'],
    check: Check,
    rename?: { name: string; actor: string }
  ): Promise<Version>;
  publish(saved: Version, actor: string, check: Check): Promise<Version>;
  retire(brandId: string, id: string, actor: string): Promise<Version>;
  discard(saved: Version): Promise<void>;
  remove(
    profile: Profile,
    versions: Pick<Version, 'id' | 'contentHash'>[],
    checkRuns: (ids: string[]) => Promise<number>
  ): Promise<void>;
}
