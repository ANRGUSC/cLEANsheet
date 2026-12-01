import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import {
  runDailyMonitorPipeline,
  type MonitorRunParams,
  type PipelineRunSummary,
} from './workflow';
import type { MonitorEnv } from './types';

/**
 * Cloudflare Workflow entrypoint wrapping `runDailyMonitorPipeline` with durable
 * `step.sleep(...)` pacing so arXiv 4-second spacing and 3-minute build reconciliation
 * polls consume zero active Worker CPU time.
 */
export class DailyArxivMonitorWorkflow extends WorkflowEntrypoint<MonitorEnv, MonitorRunParams> {
  async run(
    event: WorkflowEvent<MonitorRunParams>,
    step: WorkflowStep,
  ): Promise<PipelineRunSummary> {
    const params = event.payload ?? {};
    let sleepCounter = 0;

    return await runDailyMonitorPipeline(this.env, params, {
      runId: event.instanceId || undefined,
      runStep: async <T>(name: string, fn: () => Promise<T>) => await step.do(name, fn),
      sleepImpl: async (ms: number, label?: string) => {
        sleepCounter += 1;
        const seconds = Math.max(1, Math.ceil(ms / 1000));
        await step.sleep(`${label ?? 'sleep'}-${sleepCounter}`, `${seconds} seconds`);
      },
    });
  }
}
