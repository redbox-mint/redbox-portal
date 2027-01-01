declare module 'clean-css' {
  export default class CleanCSS {
    constructor(options: { level: { 1: { all: boolean }; 2: { all: boolean } } });
    minify(css: string): { styles: string; errors: string[] };
  }
}

declare module 'encodeurl' {
  export default function encodeUrl(target: string): string;
}

declare module 'fresh' {
  export default function fresh(request: Record<string, unknown>, response: Record<string, unknown>): boolean;
}

declare module 'js-yaml' {
  export function dump(value: unknown, options?: { lineWidth?: number }): string;
}
