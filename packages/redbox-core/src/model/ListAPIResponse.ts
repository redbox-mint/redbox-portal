import { ListAPISummary } from './ListAPISummary.js';

export class ListAPIResponse<T> {
  summary: ListAPISummary = new ListAPISummary();
  records: T[] = [];

  constructor() {}
}
