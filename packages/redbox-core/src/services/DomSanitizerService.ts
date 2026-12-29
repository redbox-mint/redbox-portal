export * from '../forms/DomSanitizer';
import type { Services } from '../forms/DomSanitizer';

export function getSanitizerState(owner: Services.DomSanitizer): 'cold' | 'warm' {
  return owner.getSanitizerState();
}

export function warmSanitizer(owner: Services.DomSanitizer): 'cold' | 'warm' {
  owner.getPurifier();
  return owner.getSanitizerState();
}
