export const JIRA_ENV_NAMES: readonly string[];
export function maskCredentials(text: unknown, secrets?: Record<string, string>): { text: string; masked: number };
export function maskDeep<T>(value: T, secrets?: Record<string, string>, key?: string): T;
