// The step allows no dependencies beyond Zod, Vitest and tsx, so there are no
// @types/node. These few declarations cover exactly what the scorer uses.

declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function writeFileSync(path: string, data: string): void;
  export function existsSync(path: string): boolean;
  export function readdirSync(path: string): string[];
}

declare module "node:path" {
  export function join(...parts: string[]): string;
  export function resolve(...parts: string[]): string;
}

declare const process: {
  argv: string[];
  exit(code?: number): void;
};

declare const console: {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
};
