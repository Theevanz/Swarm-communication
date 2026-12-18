import {
  Download,
  Flame,
  Radio,
  ShieldAlert,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useSimulation } from "../context/SimulationContext";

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
    ? { label: "Waiting for /swarm", cls: "bg-slate-800 text-slate-300 border-slate-700" }
    : status === "completed"
      ? { label: "Completed", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" }
      : { label: "Swarm Live", cls: "bg-sky-500/15 text-sky-300 border-sky-500/30" };

  return (
    <header className="shrink-0 border-b border-slate-800/90 bg-slate-900/95 px-4 py-2.5 backdrop-blur">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Brand + Observer State + Active Swarm Topic */}
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 pr-1">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-rose-500/90 to-amber-500/80 text-white shadow-sm">
              <Flame className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-sm font-semibold tracking-tight text-slate-100">
                Calm Karen Down
                {connected ? (
                  <span
                    title="WebSocket telemetry connected"
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300"
                  >
                    <Wifi className="h-2.5 w-2.5" />
                    LIVE
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                    <WifiOff className="h-2.5 w-2.5" />
                    OFFLINE
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-400">
                /swarm MCP Observer Portal
              </div>
            </div>
          </div>

          <div className="hidden h-6 w-px bg-slate-800 xl:block" />

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}
          >
            <Radio className="h-3 w-3" />
            {statusBadge.label}
          </span>

          {hasActiveSession && snapshot?.scenario.claim && (
            <div
              className="flex max-w-md items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/75 px-2.5 py-1 text-xs"
              title={snapshot.scenario.claim}
            >
              <span className="shrink-0 font-medium text-slate-400">
                {citizenCount}v{karenCount}
              </span>
              <span className="text-slate-600">·</span>
              <span className="truncate text-slate-200">{snapshot.scenario.claim}</span>
            </div>
          )}
        </div>

        {/* Live Experiment Metrics + Transcript Export */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1 text-xs">
            <span className="text-slate-400">Turns: </span>
            <span className="font-semibold text-slate-100">{metrics?.turns_survived ?? 0}</span>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1 text-xs">
            <span className="text-slate-400">Msgs: </span>
            <span className="font-semibold text-slate-100">
              {metrics?.total_public_messages ?? 0}/{snapshot?.config.max_messages ?? 50}
            </span>
          </div>

          {karenMetricsList.map((km) => {
            const convictionColor =
              km.conviction_score > 65
                ? "bg-rose-500"
                : km.conviction_score > 30
                  ? "bg-amber-400"
                  : "bg-emerald-400";
            const angerColor =
              km.anger_level >= 8
                ? "text-rose-400"
                : km.anger_level >= 5
                  ? "text-amber-300"
                  : "text-emerald-300";

            return (
              <div
                key={km.karen_id}
                className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1 text-xs"
              >
                {multiKaren && (
                  <span className="font-semibold text-rose-300">{km.karen_name}:</span>
                )}
                <span className="text-slate-400">Conviction:</span>
                <div className="h-2 w-16 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full transition-all duration-500 ${convictionColor}`}
                    style={{ width: `${km.conviction_score}%` }}
                  />
                </div>
                <span className="w-8 text-right font-semibold text-slate-100">
                  {km.conviction_score}%
                </span>
                <span className="text-slate-700">|</span>
                <ShieldAlert className={`h-3.5 w-3.5 ${angerColor}`} />
                <span className={`font-semibold ${angerColor}`}>{km.anger_level}/10</span>
              </div>
            );
          })}

          <div className="flex items-center overflow-hidden rounded-lg border border-slate-700 bg-slate-800">
            <a
              href="/api/export/json"
              className="inline-flex h-8 items-center gap-1 px-2.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
              title="Export Full Transcript + Thought Logs (JSON)"
            >
              <Download className="h-3.5 w-3.5 text-emerald-400" />
              JSON
            </a>
            <div className="h-4 w-px bg-slate-700" />
            <a
              href="/api/export/markdown"
              className="inline-flex h-8 items-center px-2.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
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
