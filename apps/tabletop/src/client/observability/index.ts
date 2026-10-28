import { trace, SpanStatusCode, Span, Attributes, context } from "@opentelemetry/api";
import { WebTracerProvider, BatchSpanProcessor, SpanProcessor, ReadableSpan } from "@opentelemetry/sdk-trace-web";
import { Span as SdkSpan } from "@opentelemetry/sdk-trace-base";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { LoggerProvider, BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { logs, SeverityNumber, LogAttributes } from "@opentelemetry/api-logs";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { FetchInstrumentation } from "@opentelemetry/instrumentation-fetch";
import { XMLHttpRequestInstrumentation } from "@opentelemetry/instrumentation-xml-http-request";

export const WEB_SERVICE_NAME = "mtg-tabletop-web";
const TRACER_NAME = WEB_SERVICE_NAME;

const globalAttrs: Attributes = {};

/** Stamp attributes (e.g. table.name) onto every span from now on. */
export function setGlobalAttrs(attrs: Attributes): void {
  Object.assign(globalAttrs, attrs);
}

class GlobalAttributesSpanProcessor implements SpanProcessor {
  onStart(span: SdkSpan): void {
    span.setAttributes(globalAttrs);
  }
  onEnd(_span: ReadableSpan): void {}
  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

interface OtelBrowserConfig {
  tracesUrl: string | null;
  logsUrl?: string | null;
  headers?: Record<string, string>;
}

let initialized = false;

export async function initTracing(): Promise<void> {
  if (initialized) return;
  initialized = true;

  let config: OtelBrowserConfig;
  try {
    const response = await fetch("/otel-config.json");
    if (!response.ok) throw new Error(`otel-config ${response.status}`);
    config = await response.json();
  } catch {
    console.log("Tabletop tracing: no /otel-config.json — browser telemetry off");
    return;
  }
  if (!config.tracesUrl) {
    console.log("Tabletop tracing: no traces destination configured — browser telemetry off");
    return;
  }

  const provider = new WebTracerProvider({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: WEB_SERVICE_NAME }),
    spanProcessors: [
      new GlobalAttributesSpanProcessor(),
      new BatchSpanProcessor(
        new OTLPTraceExporter({
          url: config.tracesUrl,
          headers: config.headers ?? {},
        })
      ),
    ],
  });
  provider.register();
  console.log(`Tabletop tracing: exporting to ${config.tracesUrl}`);

  const ignoreUrls = buildExportDestinationIgnoreUrls(config, window.location.href);

  registerInstrumentations({
    instrumentations: [new FetchInstrumentation({ ignoreUrls }), new XMLHttpRequestInstrumentation({ ignoreUrls })],
  });
  console.log("Tabletop tracing: fetch/XHR auto-instrumentation registered");

  if (config.logsUrl) {
    logs.setGlobalLoggerProvider(
      new LoggerProvider({
        resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: WEB_SERVICE_NAME }),
        processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url: config.logsUrl, headers: config.headers ?? {} }) })],
      })
    );
    reportUncaughtErrors();
    console.log(`Tabletop logging: exporting to ${config.logsUrl}`);
  }
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Fetch/XHR auto-instrumentation would otherwise trace the exporter's own outbound
 * requests to the collector (or, with ALLOW_BROWSER_DIRECT_HONEYCOMB, straight to
 * Honeycomb's ingest domain) — those spans would themselves get exported, producing
 * more spans, forever. The returned patterns must exclude both possible destinations.
 * Each URL is resolved against `origin` so a relative config value (a same-origin path,
 * e.g. `/v1/traces`) and an absolute one (cross-origin, e.g. the Honeycomb fallback) are
 * both matched exactly regardless of which shape the config happens to use.
 */
export function buildExportDestinationIgnoreUrls(config: OtelBrowserConfig, origin: string): RegExp[] {
  return [config.tracesUrl, config.logsUrl]
    .filter((url): url is string => !!url)
    .map((url) => new RegExp(`^${escapeRegExp(new URL(url, origin).href)}$`));
}

export function logError(message: string, attributes: LogAttributes = {}, error?: unknown): void {
  const withException =
    error instanceof Error
      ? { ...attributes, "exception.type": error.name, "exception.message": error.message, "exception.stacktrace": error.stack ?? "" }
      : attributes;

  logs.getLogger(WEB_SERVICE_NAME).emit({
    severityNumber: SeverityNumber.ERROR,
    severityText: "ERROR",
    body: message,
    attributes: { ...globalAttrs, ...withException } as LogAttributes,
  });
}

function reportUncaughtErrors(): void {
  window.addEventListener("error", (event) => {
    logError("uncaught error", { "browser.url": window.location.pathname }, event.error ?? new Error(event.message));
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    logError("unhandled promise rejection", { "browser.url": window.location.pathname }, reason instanceof Error ? reason : new Error(String(reason)));
  });
}

/** Run a function inside a span; errors are recorded and rethrown. */
export async function inSpan<T>(name: string, fn: (span: Span) => Promise<T> | T, attrs?: Attributes): Promise<T> {
  const tracer = trace.getTracer(TRACER_NAME);
  return tracer.startActiveSpan(name, { attributes: attrs }, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      span.recordException(err); /* adds an event, but this is exempted from the rule, because this is standard OTel procedure in this case. - jess */
      span.setAttributes({ error: true, "exception.type": err.name, "exception.message": err.message });
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      throw error;
    } finally {
      span.end();
    }
  });
}

export function currentTraceparent(): string | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (!spanContext) return undefined;
  const flags = spanContext.traceFlags.toString(16).padStart(2, "0");
  return `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`;
}
