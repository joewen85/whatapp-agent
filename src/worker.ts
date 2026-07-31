import type { SqliteStore } from "./store.js";
import type { CustomerServiceWorkflow } from "./workflow.js";

export interface InboundWorkerOptions {
  pollIntervalMs?: number;
  maxAttempts?: number;
  onError?: (error: unknown, messageId: string, attempts: number) => void;
}

export class InboundWorker {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private readonly pollIntervalMs: number;
  private readonly maxAttempts: number;

  constructor(
    private readonly store: SqliteStore,
    private readonly workflow: CustomerServiceWorkflow,
    private readonly options: InboundWorkerOptions = {},
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.maxAttempts = options.maxAttempts ?? 5;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.pollIntervalMs);
    this.timer.unref();
    void this.tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  async drain(maxJobs = 100): Promise<number> {
    let processed = 0;
    while (processed < maxJobs) {
      const job = this.store.claimNextInboundJob();
      if (!job) break;
      try {
        await this.workflow.handleIncoming(job.message);
        this.store.completeInboundJob(job.message.id);
      } catch (error) {
        this.store.retryInboundJob(
          job.message.id,
          job.attempts,
          errorMessage(error),
          this.maxAttempts,
        );
        this.options.onError?.(error, job.message.id, job.attempts);
      }
      processed += 1;
    }
    return processed;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = this.drain(20).then(() => undefined).finally(() => {
      this.running = undefined;
    });
    await this.running;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown worker error";
}
