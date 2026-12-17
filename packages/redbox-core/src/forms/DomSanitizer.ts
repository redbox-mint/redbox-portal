import _ from 'lodash';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import { type DomPurifyConfig, safeSvgUriRegexp } from '../config/dompurify.config';
import domPurify = require('dompurify');
import { Buffer } from 'node:buffer';
export interface DomSanitizerInput {
  readonly config: { readonly record?: unknown; readonly dompurify?: DomPurifyConfig };
  readonly log: ILogger;
  readonly sharedPurifier?: () => DomPurifyInstance;
  readonly freshPurifier?: () => DomPurifyInstance;
}
export type DomPurifyInstance = {
  sanitize: (input: string, config?: Record<string, unknown>) => string;
  removed?: unknown[];
  addHook: (hook: string, cb: (...args: unknown[]) => void) => void;
  removeHook: (hook: string) => void;
};

type SanitizerAttribute = {
  name: string;
};

type SanitizerNode = {
  tagName?: string;
  attributes?: ArrayLike<SanitizerAttribute>;
  remove: () => void;
  removeAttribute: (name: string) => void;
  getAttribute: (name: string) => string | null;
};

const getUnsafeSvgReferenceError = (value: string): string | null => {
  const reference = value.toLowerCase().trim();
  if (reference.startsWith('javascript:')) return 'javascript-protocol';
  if (reference.startsWith('vbscript:')) return 'vbscript-protocol';
  if (reference.startsWith('data:')) return 'data-url-embed';
  if (reference.startsWith('http:') || reference.startsWith('https:') || reference.startsWith('//')) {
    return 'external-ref';
  }
  return safeSvgUriRegexp.test(reference) ? null : 'unsafe-uri-reference';
};

const isSanitizerNode = (candidate: unknown): candidate is SanitizerNode => {
  if (!candidate || typeof candidate !== 'object') {
    return false;
  }
  const record = candidate as Record<string, unknown>;
  return (
    typeof record.remove === 'function' &&
    typeof record.removeAttribute === 'function' &&
    typeof record.getAttribute === 'function'
  );
};

const isDomPurifyConfig = (candidate: unknown): candidate is DomPurifyConfig => {
  if (!candidate || typeof candidate !== 'object') {
    return false;
  }
  const record = candidate as Record<string, unknown>;
  return typeof record.profiles === 'object' && record.profiles !== null;
};

// Direct Sails profiles bypass the portal loader. Keep its URI data constraints here
// and let DOMPurify use its default for malformed legacy values.
const compileUriRule = (rule: unknown): RegExp | undefined => {
  if (rule instanceof RegExp) return rule;
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return undefined;
  const prototype = Object.getPrototypeOf(rule);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  if (Reflect.ownKeys(rule).some((key) => key !== 'source' && key !== 'flags')) return undefined;

  const source: unknown = Object.getOwnPropertyDescriptor(rule, 'source')?.value;
  const flagsProperty = Object.getOwnPropertyDescriptor(rule, 'flags');
  if (flagsProperty && !('value' in flagsProperty)) return undefined;
  const flags: unknown = flagsProperty?.value;
  if (typeof source !== 'string' || source.length > 4096) return undefined;
  if (flags !== undefined && (typeof flags !== 'string' || !/^[dimsuv]*$/.test(flags))) return undefined;
  try {
    return new RegExp(source, flags);
  } catch {
    return undefined;
  }
};

export namespace Services {
  /**
   * SVG and DOM sanitization service using DOMPurify.
   *
   * This service provides secure sanitization of SVG and other DOM content using
   * configurable DOMPurify profiles defined in config/dompurify.js.
   *
   * Security Approach & OWASP References:
   * ======================================
   * This service implements defense-in-depth sanitization following OWASP recommendations:
   *
   * 1. **DOMPurify Library** (OWASP Recommended):
   *    - Uses DOMPurify, an OWASP-recommended DOM sanitization library
   *    - Reference: https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html#html-sanitization
   *    - DOMPurify GitHub: https://github.com/cure53/DOMPurify
   *    - Actively maintained with regular security audits
   *
   * 2. **Multi-Layer Validation** (Defense in Depth):
   *    - Pre-sanitization validation: Size limits, structural checks, dangerous pattern detection
   *    - DOMPurify sanitization: Main sanitization pass with configurable profiles
   *    - Post-sanitization validation: Final security checks for remaining dangerous patterns
   *    - Reference: https://owasp.org/www-community/Defense_in_Depth
   *
   * 3. **SVG-Specific Threats Addressed**:
   *    - Script injection via <script> tags, event handlers (onclick, onload, etc.)
   *    - JavaScript/VBScript protocols in href/xlink:href attributes
   *    - Data URLs that could contain malicious payloads
   *    - Foreign object elements allowing arbitrary HTML injection
   *    - CDATA sections and processing instructions
   *    - External resource references (http/https URLs)
   *    - Reference: https://owasp.org/www-community/attacks/Billion_laughs_attack
   *    - Reference: https://owasp.org/www-community/attacks/Cross-site_Scripting_(XSS)
   *
   * 4. **Protocol Validation**:
   *    - Blocks dangerous protocols: javascript:, vbscript:, data:, file:, etc.
   *    - Blocks external references to prevent privacy leaks and SSRF
   *    - Reference: https://cheatsheetseries.owasp.org/cheatsheets/AJAX_Security_Cheat_Sheet.html
   *
   * 5. **Content Security Policy (CSP) Compatible**:
   *    - Sanitized content is safe for use with strict CSP
   *    - No inline scripts or event handlers in output
   *    - Reference: https://cheatsheetseries.owasp.org/cheatsheets/Content_Security_Policy_Cheat_Sheet.html
   *
   * 6. **Size & Complexity Limits**:
   *    - Prevents billion laughs attacks and resource exhaustion
   *    - Configurable maximum size limits
   *    - Nesting depth validation
   *
   * Available profiles:
   * - 'svg': Strict SVG sanitization for user-uploaded SVG files
   * - 'html': General HTML content sanitization for rich text
   * - 'email': Email formatting with remote images and restricted URLs
   * - 'minimal': Light sanitization for trusted content
   *
   * Usage:
   * - sanitize(svg): Sanitizes SVG content with full validation and error reporting
   * - sanitizeWithProfile(content, profile): Generic sanitization with any profile
   *
   * Security Notes:
   * - Always validate sanitization results before rendering
   * - Review errors array for blocked threats
   * - Consider additional application-specific validation
   * - Keep DOMPurify updated for latest security patches
   */
  export class DomSanitizer {
    private window?: import('jsdom').DOMWindow;
    private purifier?: DomPurifyInstance;
    public constructor(private readonly input: DomSanitizerInput) {}
    private createPurifier(): DomPurifyInstance {
      if (this.input.freshPurifier) return this.input.freshPurifier();
      if (!this.window) {
        const { JSDOM } = require('jsdom') as typeof import('jsdom');
        this.window = new JSDOM('', { pretendToBeVisual: true }).window;
      }
      return domPurify(this.window) as unknown as DomPurifyInstance;
    }
    public getPurifier(): DomPurifyInstance {
      return this.input.sharedPurifier?.() ?? (this.purifier ??= this.createPurifier());
    }
    public getSanitizerState(): 'cold' | 'warm' {
      return this.purifier ? 'warm' : 'cold';
    }
    public async close(): Promise<void> {
      this.purifier = undefined;
      this.window?.close();
      this.window = undefined;
    }

    getMaxBytes(): number {
      return _.get(this.input.config, 'record.form.svgMaxBytes', 1048576) as number; // 1MB default
    }

    /**
     * Generic DOM sanitization method that can use any configured profile.
     * @param content - The content to sanitize
     * @param profileName - The DOMPurify profile to use
     * @returns Sanitized content
     */
    sanitizeWithProfile(content: string, profileName: string = 'html'): string {
      if (!_.isString(content)) {
        throw new Error('Content must be a string');
      }

      try {
        const config = this.getDOMPurifyConfig(profileName);
        const sanitized = this.getPurifier().sanitize(content, config);
        return String(sanitized);
      } catch (error) {
        this.input.log.error(`DomSanitizerService: Error sanitizing content with profile '${profileName}':`);
        throw error;
      }
    }

    /** Strict email profile with attribute-specific URL checks (DOMPurify permits data images by default). */
    sanitizeEmail(
      content: string,
      includeRemovals = false,
    ): { sanitized: string; removed: boolean; removals?: Array<{ element?: string; attribute?: string }> } {
      if (typeof content !== 'string') throw new Error('Content must be a string');
      if (!this.input.config.dompurify?.profiles?.email) throw new Error('DOMPurify email profile is required');
      const instance = this.createPurifier();
      let removed = false;
      const removals: Array<{ element?: string; attribute?: string }> = [];
      // Names only: no attribute values, node text, URLs, or serialized markup.
      const safeName = (name: string | undefined) =>
        name && /^[a-z][a-z0-9:-]{0,63}$/i.test(name) ? name.toLowerCase() : 'other';
      instance.addHook('uponSanitizeAttribute', (node: unknown, event: unknown) => {
        const attribute = event as { attrName: string; attrValue: string; keepAttr: boolean };
        const name = attribute.attrName.toLowerCase();
        const value = attribute.attrValue.trim();
        const tag = (node as { tagName?: string }).tagName?.toLowerCase();
        const unsafe = name.startsWith('on') ||
          (name === 'href' && (tag !== 'a' || !/^(?:https?:\/\/|mailto:)/i.test(value))) ||
          (name === 'src' && (tag !== 'img' || !/^https?:\/\//i.test(value))) ||
          // Keep inline presentation, but no CSS execution, escapes or resource loading.
          (name === 'style' &&
            /url\s*\(|(?:image-set|image|src|expression)\s*\(|(?:javascript|vbscript|data)\s*:|@|\\|\/\*|behavior\s*:|-moz-binding/i
              .test(value));
        if (unsafe) {
          attribute.keepAttr = false;
          removed = true;
          removals.push({ element: safeName(tag), attribute: safeName(name) });
        }
      });
      try {
        const sanitized = String(instance.sanitize(content, this.getDOMPurifyConfig('email')));
        // DOMPurify records its parser-created BODY wrapper as removed when
        // BODY is absent from ALLOWED_TAGS. Attribute removals on that wrapper
        // still count; serialization/HTML normalization alone does not.
        const removedContent = instance.removed?.some((entry) => {
          const removal = entry as { element?: { tagName?: string }; attribute?: unknown };
          return removal.attribute || removal.element?.tagName !== 'BODY';
        });
        for (const entry of instance.removed ?? []) {
          const item = entry as {
            element?: { tagName?: string };
            attribute?: { name?: string };
            from?: { tagName?: string };
          };
          if (item.attribute) {
            removals.push({ element: safeName(item.from?.tagName), attribute: safeName(item.attribute.name) });
          } else if (item.element?.tagName !== 'BODY') removals.push({ element: safeName(item.element?.tagName) });
        }
        const unique = [...new Map(removals.map((item) => [JSON.stringify(item), item])).values()];
        return {
          sanitized,
          removed: removed || Boolean(removedContent),
          ...(includeRemovals ? { removals: unique } : {}),
        };
      } finally {
        instance.removeHook('uponSanitizeAttribute');
      }
    }

    /**
     * Get DOMPurify configuration for the specified profile.
     * @param profileName - The configuration profile to use (defaults to 'svg')
     */
    public getDOMPurifyConfig(profileName: string = 'svg') {
      const rawConfig = _.get(this.input.config, 'dompurify', {});
      const dompurifyConfig = isDomPurifyConfig(rawConfig)
        ? rawConfig
        : ({ profiles: {}, defaultProfile: 'svg', hooks: {}, globalSettings: {} } as DomPurifyConfig);
      const profiles = dompurifyConfig.profiles || {};
      const globalSettings = dompurifyConfig.globalSettings || {};

      // Get the requested profile or fall back to default
      const profile = profiles[profileName] || profiles[dompurifyConfig.defaultProfile] || profiles.svg;

      if (!profile) {
        this.input.log.error(
          `DomSanitizerService: DOMPurify profile '${profileName}' not found and no fallback available`,
        );
        throw new Error(`DOMPurify configuration profile '${profileName}' not found`);
      }

      // Merge profile settings with global settings
      const config = { ...globalSettings, ...profile };
      if (Object.prototype.hasOwnProperty.call(profile, 'ALLOWED_URI_REGEXP')) {
        config.ALLOWED_URI_REGEXP = compileUriRule(config.ALLOWED_URI_REGEXP);
      }
      return config;
    }

    /**
     * Validate href/xlink:href attributes to ensure they are safe.
     */
    public validateHrefAttributes(svg: string): { valid: boolean; errors: string[] } {
      const errors: string[] = [];

      // Match href attributes with both quoted and unquoted values
      // Group 1: quoted value (single or double quotes)
      // Group 2: unquoted value (non-whitespace, non->)
      const hrefPattern = /(?:href|xlink:href)\s*=\s*(?:["']([^"']*)["']|([^\s>]+))/gi;
      let match;

      while ((match = hrefPattern.exec(svg)) !== null) {
        // Use whichever capture group matched (quoted = group 1, unquoted = group 2)
        const url = match[1] !== undefined ? match[1] : match[2];
        const error = getUnsafeSvgReferenceError(url);
        if (error && !errors.includes(error)) errors.push(error);
      }

      return { valid: errors.length === 0, errors };
    }

    /**
     * Sanitize an SVG string using DOMPurify.
     * Returns object with safety status, sanitized markup, and errors/warnings.
     */
    sanitize(svg: string): {
      safe: boolean;
      sanitized: string;
      errors: string[];
      warnings: string[];
      info: { originalBytes: number; sanitizedBytes: number };
    } {
      const errors: string[] = [];
      const warnings: string[] = [];

      // Enhanced input validation
      if (!_.isString(svg)) {
        errors.push('not-a-string');
        return { safe: false, sanitized: '', errors, warnings, info: { originalBytes: 0, sanitizedBytes: 0 } };
      }

      // Check for null bytes and other control characters
      const containsControlCharacters = Array.from(svg).some((char) => {
        const code = char.charCodeAt(0);
        return (code >= 0 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127;
      });
      if (containsControlCharacters) {
        errors.push('contains-control-characters');
      }

      const originalBytes = Buffer.byteLength(svg, 'utf8');
      const max = this.getMaxBytes();
      if (originalBytes > max || svg.length > max) {
        if (originalBytes > max) {
          errors.push('too-large');
        }
        if (svg.length > max) {
          errors.push('string-too-long');
        }
        return { safe: false, sanitized: '', errors, warnings, info: { originalBytes, sanitizedBytes: 0 } };
      }

      // Basic structural check
      if (!/<svg[\s>]/i.test(svg)) {
        errors.push('missing-svg-root');
      }

      // Check for excessive nesting and element count (resource exhaustion protection)
      const svgStructure = this.inspectSvgStructure(svg);
      if (svgStructure.maxDepth > 1000) {
        errors.push('excessive-nesting');
      }
      if (svgStructure.totalElements > 100000) {
        errors.push('excessive-elements');
      }

      // Check for suspicious CDATA sections
      if (/<!\[CDATA\[/i.test(svg)) {
        errors.push('cdata-section');
      }

      // Check for processing instructions
      if (/<\?\w+/i.test(svg)) {
        warnings.push('processing-instructions');
      }

      // Pre-validation: Check for dangerous patterns before sanitization
      const hrefValidation = this.validateHrefAttributes(svg);
      if (!hrefValidation.valid) {
        errors.push(...hrefValidation.errors);
      }

      // Check for script elements
      if (/<script[\s>]/i.test(svg)) {
        errors.push('script-element');
      }

      // Check for foreign object elements
      if (/<foreignObject[\s>]/i.test(svg)) {
        errors.push('foreign-object');
      }

      try {
        // Use DOMPurify to sanitize the SVG
        const config = this.getDOMPurifyConfig();

        const beforeSanitizeElementsHook = (node: unknown) => {
          if (!isSanitizerNode(node)) {
            return;
          }
          if (node.tagName && /^(script|iframe|embed|object|applet)$/i.test(node.tagName)) {
            node.remove();
          }
        };

        const beforeSanitizeAttributesHook = (node: unknown) => {
          if (!isSanitizerNode(node)) {
            return;
          }
          if (node.attributes) {
            const attrs = Array.from(node.attributes);
            attrs.forEach((attr) => {
              if (attr.name.toLowerCase().startsWith('on')) {
                node.removeAttribute(attr.name);
                warnings.push('event-handlers-removed');
              }
            });
          }

          const href = node.getAttribute('href') || node.getAttribute('xlink:href');
          if (!href) {
            return;
          }

          const hrefError = getUnsafeSvgReferenceError(href);
          if (hrefError) {
            if (!errors.includes(hrefError)) errors.push(hrefError);
            node.removeAttribute('href');
            node.removeAttribute('xlink:href');
          }
        };

        const domPurifyForCall = this.createPurifier();
        domPurifyForCall.addHook('beforeSanitizeElements', beforeSanitizeElementsHook);
        domPurifyForCall.addHook('beforeSanitizeAttributes', beforeSanitizeAttributesHook);

        let sanitized: unknown;
        try {
          sanitized = domPurifyForCall.sanitize(svg, config);
        } finally {
          domPurifyForCall.removeHook('beforeSanitizeAttributes');
          domPurifyForCall.removeHook('beforeSanitizeElements');
        }

        // Post-sanitization validation
        // Convert TrustedHTML to string for further processing
        let working = String(sanitized);

        // Final security checks for any remaining dangerous patterns
        const dangerousPatterns = [
          { pattern: /javascript\s*:/gi, error: 'javascript-protocol-found' },
          { pattern: /vbscript\s*:/gi, error: 'vbscript-protocol-found' },
          // Block all data URLs - they can be used to embed malicious content
          // Pattern matches "data:" followed by any content (MIME type, encoding, data)
          // Examples blocked: data:text/html, data:image/svg+xml, data:application/javascript, etc.
          { pattern: /data\s*:[^,\s]*[,\s]/gi, error: 'unsafe-data-url-found' },
          { pattern: /<script[\s>]/gi, error: 'script-element-found' },
          { pattern: /<\/script\s*>/gi, error: 'script-closing-tag-found' },
          { pattern: /on\w+\s*=/gi, error: 'event-handler-found' },
        ];

        dangerousPatterns.forEach((check) => {
          if (check.pattern.test(working)) {
            errors.push(check.error);
            // Remove the dangerous content
            working = working.replace(check.pattern, '');
          }
        });

        // Collapse excessive whitespace
        working = working.replace(/\s{2,}/g, ' ').trim();

        const sanitizedBytes = Buffer.byteLength(working, 'utf8');
        const safe = errors.length === 0;

        return {
          safe,
          sanitized: working,
          errors,
          warnings,
          info: { originalBytes, sanitizedBytes },
        };
      } catch (_error) {
        // Handle any DOMPurify errors
        errors.push('sanitization-error');
        this.input.log.error('SVG sanitization error:');

        return {
          safe: false,
          sanitized: '',
          errors,
          warnings,
          info: { originalBytes, sanitizedBytes: 0 },
        };
      }
    }

    public inspectSvgStructure(svg: string): { maxDepth: number; totalElements: number } {
      const tagRegex = /<\s*(\/)?\s*([a-zA-Z][\w:.-]*)([^>]*)>/g;
      let depth = 0;
      let maxDepth = 0;
      let totalElements = 0;

      let match: RegExpExecArray | null;
      while ((match = tagRegex.exec(svg)) !== null) {
        const isClosingTag = Boolean(match[1]);
        const trailingSegment = match[3] ?? '';
        const isSelfClosingTag = /\/\s*$/.test(trailingSegment);

        if (isClosingTag) {
          depth = Math.max(0, depth - 1);
          continue;
        }

        totalElements += 1;
        depth += 1;
        if (depth > maxDepth) {
          maxDepth = depth;
        }

        if (isSelfClosingTag) {
          depth = Math.max(0, depth - 1);
        }
      }

      return { maxDepth, totalElements };
    }
  }
}
