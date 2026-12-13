import { PrintJobDto } from "../types";

export const JOB_POLL_INTERVAL_MS = 4000;
export const JOB_POLL_MAX_BACKOFF_MS = 30000;

/**
 * Merges a fresh jobs page into current state. Incoming rows win for
 * status and amounts, while detail-only fields already fetched for the
 * selected job (the events timeline) survive a list refresh. Jobs absent
 * from the latest page are dropped, which keeps cancelled or expired rows
 * from lingering after a socket event was missed.
 */
export function mergePolledJobs(
  current: PrintJobDto[],
  incoming: PrintJobDto[],
): PrintJobDto[] {
  const currentById = new Map(current.map((job) => [job.id, job]));
  const seen = new Set<string>();
  const merged: PrintJobDto[] = [];

  for (const job of incoming) {
    if (seen.has(job.id)) continue;
    seen.add(job.id);
    const previous = currentById.get(job.id);
    merged.push(
      previous
        ? {
            ...previous,
            ...job,
            events:
              job.events && job.events.length > 0
                ? job.events
                : previous.events,
          }
        : job,
    );
  }

  return merged.sort(
    (a, b) =>
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export function findNewPendingJobs(
  previous: PrintJobDto[],
  next: PrintJobDto[],
): PrintJobDto[] {
  const known = new Set(previous.map((job) => job.id));
  return next.filter(
    (job) => !known.has(job.id) && job.status === "PENDING_APPROVAL",
  );
}

export interface JobPollerOptions {
  fetchJobs: () => Promise<PrintJobDto[]>;
  onJobs: (jobs: PrintJobDto[]) => void;
  onError?: (error: unknown) => void;
  intervalMs?: number;
  maxBackoffMs?: number;
  isOnline?: () => boolean;
  isVisible?: () => boolean;
}

/**
 * Small self-scheduling poller. It never overlaps requests, backs off
 * after failures, and can be nudged immediately on reconnect or focus.
 * Socket.IO remains the fast path; polling is the correctness fallback
 * for autoscaled hosted APIs where an event can land on another instance.
 */
export class JobPoller {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private inFlight = false;
  private failures = 0;
  private readonly intervalMs: number;
  private readonly maxBackoffMs: number;

  constructor(private readonly options: JobPollerOptions) {
    this.intervalMs = options.intervalMs ?? JOB_POLL_INTERVAL_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? JOB_POLL_MAX_BACKOFF_MS;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.schedule(0);
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  refreshNow() {
    if (!this.running || this.inFlight) return;
    if (this.timer) clearTimeout(this.timer);
    this.schedule(0);
  }

  private schedule(delayMs: number) {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      void this.poll();
    }, delayMs);
  }

  private async poll() {
    if (!this.running || this.inFlight) return;
    const online = this.options.isOnline?.() ?? true;
    const visible = this.options.isVisible?.() ?? true;
    if (!online || !visible) {
      this.schedule(this.intervalMs);
      return;
    }

    this.inFlight = true;
    try {
      const jobs = await this.options.fetchJobs();
      this.failures = 0;
      if (this.running) this.options.onJobs(jobs);
      this.schedule(this.intervalMs);
    } catch (error) {
      this.failures += 1;
      this.options.onError?.(error);
      const delay = Math.min(
        this.maxBackoffMs,
        this.intervalMs * 2 ** Math.min(this.failures, 4),
      );
      this.schedule(delay);
    } finally {
      this.inFlight = false;
    }
  }
}
