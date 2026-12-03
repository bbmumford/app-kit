// Telemetry (sampled, for operators) and audit (durable, who did what) are separate ports. Event names and property
// names are fixed (see KitEventName in @bbmumford/bot-contracts) so one workbook reads every app. No transcripts, no
// tokens, no write arguments in telemetry.

export type Props = Record<string, string | number | boolean | null | undefined>;

export interface Telemetry {
  event(name: string, props: Props, measures?: Record<string, number>): void;
  exception(err: unknown, props?: Record<string, string>): void;
}

export interface AuditEntry {
  correlationId: string;
  /** The person (Entra object id) or the non-person principal (`agent:<key>`, `system:<key>`). */
  who: string;
  /** The client acting for them (`agent:<key>`), when it isn't the person themselves. */
  via?: string;
  roles: string[];
  op: string;
  target?: string;
  decision: 'allow' | 'deny' | 'done' | 'failed' | 'unverified';
  rule?: string;
  detail?: string;
  at?: string;
}
export interface AuditSink { write(e: AuditEntry): Promise<void> }

export interface MemoryTelemetry extends Telemetry {
  events: { name: string; props: Props; measures?: Record<string, number> }[];
  errors: { err: unknown; props?: Record<string, string> }[];
}
export function memoryTelemetry(): MemoryTelemetry {
  const events: MemoryTelemetry['events'] = [];
  const errors: MemoryTelemetry['errors'] = [];
  return {
    events, errors,
    event(name, props, measures) { events.push({ name, props, ...(measures ? { measures } : {}) }); },
    exception(err, props) { errors.push({ err, ...(props ? { props } : {}) }); }
  };
}

/** One JSON line per event on a writer (the container's stdout goes to the log workspace). */
export function lineTelemetry(write: (line: string) => void): Telemetry {
  return {
    event(name, props, measures) { write(JSON.stringify({ t: new Date().toISOString(), event: name, ...props, ...(measures ?? {}) })); },
    exception(err, props) {
      const e = err as { name?: string; message?: string };
      write(JSON.stringify({ t: new Date().toISOString(), event: 'exception', type: e?.name ?? typeof err, message: String(e?.message ?? err).slice(0, 500), ...(props ?? {}) }));
    }
  };
}

export const nullTelemetry: Telemetry = { event() { /* off */ }, exception() { /* off */ } };

export function memoryAudit(): AuditSink & { entries: AuditEntry[] } {
  const entries: AuditEntry[] = [];
  return { entries, async write(e) { entries.push({ ...e, at: e.at ?? new Date().toISOString() }); } };
}
