// Ambient module declarations for Cloudflare Workers Vitest runtime (`workerd`)
// Kept free of top-level imports/exports so `declare module` works under `tsc --noEmit`.

declare module 'cloudflare:workers' {
  export type TestMonitorEnv = import('../../monitor-worker/src/types').MonitorEnv & {
    TEST_MIGRATIONS: import('@cloudflare/vitest-plugin').D1Migration[];
    TEST_MONITOR_WRANGLER_TOML: string;
  };

  export const env: TestMonitorEnv;
  export const exports: {
    default: {
      fetch(input: Request | string, init?: RequestInit): Promise<Response>;
      scheduled(controller: { scheduledTime: number; cron: string }): Promise<void>;
    };
  };
}

declare module 'cloudflare:test' {
  export interface WorkflowStepSelector {
    name: string;
    index?: number;
  }

  export interface WorkflowInstanceModifier {
    disableSleeps(steps?: WorkflowStepSelector[]): Promise<void>;
    disableRetryDelays(steps?: WorkflowStepSelector[]): Promise<void>;
    mockStepResult(step: WorkflowStepSelector, stepResult: unknown): Promise<void>;
    mockStepError(step: WorkflowStepSelector, error: Error, times?: number): Promise<void>;
  }

  export interface WorkflowInstanceIntrospector {
    modify(fn: (m: WorkflowInstanceModifier) => Promise<void>): Promise<WorkflowInstanceIntrospector>;
    waitForStatus(status: string): Promise<void>;
    getOutput(): Promise<unknown>;
    getError(): Promise<{ name: string; message: string }>;
    dispose(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
  }

  export interface WorkflowIntrospector {
    modifyAll(fn: (m: WorkflowInstanceModifier) => Promise<void>): Promise<void>;
    get(): Promise<WorkflowInstanceIntrospector[]>;
    dispose(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
  }

  export const SELF: {
    fetch(input: Request | string, init?: RequestInit): Promise<Response>;
  };

  export function reset(): Promise<void>;
  export function applyD1Migrations(
    db: NonNullable<import('../../monitor-worker/src/types').MonitorEnv['MONITOR_DB']>,
    migrations: import('@cloudflare/vitest-plugin').D1Migration[],
    migrationsTableName?: string,
  ): Promise<void>;
  export function introspectWorkflow(
    binding: NonNullable<import('../../monitor-worker/src/types').MonitorEnv['MONITOR_WORKFLOW']>,
  ): Promise<WorkflowIntrospector>;
  export function createScheduledController(options?: {
    scheduledTime?: Date | number;
    cron?: string;
  }): { scheduledTime: number; cron: string; noRetry(): void };
  export function createExecutionContext(): {
    waitUntil(promise: Promise<unknown>): void;
    passThroughOnException(): void;
  };
  export function waitOnExecutionContext(ctx: {
    waitUntil(promise: Promise<unknown>): void;
  }): Promise<void>;
}
