import type { ExportJobModel } from '../../model/storage/ExportJobModel.js';

type Predicate<T> =
  | T
  | {
      $eq?: T;
      $ne?: T;
      $in?: readonly T[];
      $gt?: NonNullable<T>;
      $gte?: NonNullable<T>;
      $lt?: NonNullable<T>;
      $lte?: NonNullable<T>;
    };

export type ExportJobFilter = {
  [K in keyof ExportJobModel]?: Predicate<ExportJobModel[K]>;
} & {
  $or?: readonly ExportJobFilter[];
  $and?: readonly ExportJobFilter[];
};

export interface ExportJobs {
  insert(row: ExportJobModel): Promise<void>;
  findOne(criteria: ExportJobFilter): Promise<ExportJobModel | null>;
  list(criteria: ExportJobFilter, limit: number): Promise<ExportJobModel[]>;
  updateOne(criteria: ExportJobFilter, patch: Partial<ExportJobModel>): Promise<ExportJobModel | null>;
  updateMany(criteria: ExportJobFilter, patch: Partial<ExportJobModel>): Promise<void>;
  deleteMany(criteria: ExportJobFilter): Promise<void>;
  cleanupCandidates(criteria: ExportJobFilter): AsyncIterable<ExportJobModel>;
  distinctDiskNames(): Promise<string[]>;
}

export interface ExportJobStore extends Omit<ExportJobs, 'cleanupCandidates'> {
  cleanupPage: (criteria: ExportJobFilter, limit: number) => Promise<ExportJobModel[]>;
}

export function exportJobRow(value: Record<string, unknown>): ExportJobModel {
  const { _id, ...row } = value;
  return row as unknown as ExportJobModel;
}
