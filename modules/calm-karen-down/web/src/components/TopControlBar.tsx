import {
  Download,
  Flame,
  Radio,
  ShieldAlert,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useSimulation } from "../context/SimulationContext";
import { apiUrl } from "../utils/basePath";

export function TopControlBar() {
  const { snapshot, connected } = useSimulation();

  const agents = snapshot?.agents ?? [];
  const hasActiveSession = agents.length > 0;
  const status = snapshot?.status ?? "idle";
  const metrics = snapshot?.karen_metrics;
  const karenMetricsList =
    snapshot?.karens_metrics && snapshot.karens_metrics.length > 0
      ? snapshot.karens_metrics
      : hasActiveSession && metrics
        ? [metrics]
        : [];
  const multiKaren = karenMetricsList.length > 1;

  const citizenCount = agents.filter((a) => a.role === "citizen").length;
  const karenCount = agents.filter((a) => a.role === "karen").length;

  const statusBadge = !hasActiveSession
    ? { label: "Waiting for /swarm", cls: "bg-slate-100 text-slate-600 border-slate-200" }
    : status === "completed"
      ? { label: "Completed", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" }
      : { label: "Swarm Live", cls: "bg-sky-50 text-sky-700 border-sky-200" };

  return (
    <header className="shrink-0 border-b border-slate-200 bg-white px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Brand + Observer State + Active Swarm Topic */}
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 pr-1">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-rose-50 border border-rose-200 text-rose-600">
              <Flame className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-sm font-semibold tracking-tight text-slate-900">
                Calm Karen Down
                {connected ? (
                  <span
                    title="WebSocket telemetry connected"
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700"
                  >
                    <Wifi className="h-2.5 w-2.5" />
                    LIVE
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
                    <WifiOff className="h-2.5 w-2.5" />
                    OFFLINE
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-500">
                /swarm MCP Observer Portal
              </div>
            </div>
          </div>

          <div className="hidden h-6 w-px bg-slate-200 xl:block" />

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}
          >
            <Radio className="h-3 w-3" />
            {statusBadge.label}
          </span>

          {hasActiveSession && snapshot?.scenario.claim && (
            <div
              className="flex max-w-md items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs"
              title={snapshot.scenario.claim}
            >
              <span className="shrink-0 font-mono font-medium text-slate-500">
                {citizenCount}v{karenCount}
              </span>
              <span className="text-slate-300">·</span>
              <span className="truncate text-slate-700">{snapshot.scenario.claim}</span>
            </div>
          )}
        </div>

        {/* Live Experiment Metrics + Transcript Export */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs">
            <span className="text-slate-500">Turns: </span>
            <span className="font-mono font-semibold text-slate-900">{metrics?.turns_survived ?? 0}</span>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs">
            <span className="text-slate-500">Msgs: </span>
            <span className="font-mono font-semibold text-slate-900">
              {metrics?.total_public_messages ?? 0}/{snapshot?.config.max_messages ?? 50}
            </span>
          </div>

          {karenMetricsList.map((km) => {
            const convictionColor =
              km.conviction_score > 65
                ? "bg-rose-500"
                : km.conviction_score > 30
                  ? "bg-amber-500"
                  : "bg-emerald-500";
            const angerColor =
              km.anger_level >= 8
                ? "text-rose-600"
                : km.anger_level >= 5
                  ? "text-amber-600"
                  : "text-emerald-600";

            return (
              <div
                key={km.karen_id}
                className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs"
              >
                {multiKaren && (
                  <span className="font-semibold text-rose-700">{km.karen_name}:</span>
                )}
                <span className="text-slate-500">Conviction:</span>
                <div className="h-2 w-16 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className={`h-full transition-all duration-500 ${convictionColor}`}
                    style={{ width: `${km.conviction_score}%` }}
                  />
                </div>
                <span className="w-8 text-right font-mono font-semibold text-slate-900">
                  {km.conviction_score}%
                </span>
                <span className="text-slate-300">|</span>
                <ShieldAlert className={`h-3.5 w-3.5 ${angerColor}`} />
                <span className={`font-mono font-semibold ${angerColor}`}>{km.anger_level}/10</span>
              </div>
            );
          })}

          <div className="flex items-center overflow-hidden rounded-lg border border-slate-200 bg-white">
            <a
              href={apiUrl("api/export/json")}
              className="inline-flex h-8 items-center gap-1 px-2.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
              title="Export Full Transcript + Thought Logs (JSON)"
            >
              <Download className="h-3.5 w-3.5 text-emerald-600" />
              JSON
            </a>
            <div className="h-4 w-px bg-slate-200" />
            <a
              href={apiUrl("api/export/markdown")}
              className="inline-flex h-8 items-center px-2.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
              title="Export Full Transcript + Thought Logs (Markdown)"
            >
              MD
            </a>
          </div>
        </div>
      </div>
    </header>
  );
}
