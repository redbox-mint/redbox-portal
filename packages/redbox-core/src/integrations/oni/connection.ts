import trimEnd from 'lodash/trimEnd.js';
import type { OniIngestionConfig } from '../../configmodels/OniPublishing.js';

export function oniIngestionHeaders(config: OniIngestionConfig) {
  return { Authorization: `Bearer ${config.adminToken}`, Accept: 'application/json' };
}
export function oniIndexStatusUrl(config: OniIngestionConfig, type: 'structural' | 'search') {
  return `${trimEnd(config.apiUrl, '/')}/admin/index/${type}`;
}
