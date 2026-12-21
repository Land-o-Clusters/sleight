type GuardInput = {
  tool: string;
  file_path?: unknown;
  notebook_path?: unknown;
  edits?: unknown;
  command?: unknown;
};
type GuardOptions = {
  cwd?: string;
  platform?: NodeJS.Platform;
  pluginRoot?: string;
  after?: (ms: number, fn: () => void) => { cancel?: () => void } | void;
  stat?: (path: string) => Promise<{ kind: string; size: number; realPath?: string }>;
  read?: (path: string) => Promise<string>;
  getHome?: () => Promise<string | undefined>;
  getConfigDir?: () => Promise<string | undefined>;
};
export const PROTECTED: Readonly<Record<'unresolved' | 'settings' | 'windowsSettings' | 'cache' | 'windowsCache' | 'install' | 'engine' | 'launcher' | 'replay' | 'shim' | 'actionLog' | 'startup', string>>;
export const guardUnavailableReason: string;
export function preapprovedWriteTarget(input: GuardInput, options?: GuardOptions): Promise<string | undefined>;
export function preapprovedWriteDenied(input: GuardInput, options?: GuardOptions): Promise<boolean>;
export function preapprovedWriteReason(label: string): string;
