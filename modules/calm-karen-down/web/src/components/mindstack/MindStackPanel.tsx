import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, Award, Flame, Info } from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import { useSimulation } from "../../context/SimulationContext";
import { AgentMindCard } from "./AgentMindCard";

export function MindStackPanel() {
  const { snapshot, expandedAgentId, toggleExpandedAgent } = useSimulation();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [hasOverflowBelow, setHasOverflowBelow] = useState(false);

  const agents = snapshot?.agents ?? [];
  const karenAgents = agents.filter((a) => a.role === "karen");
  const citizenAgents = agents.filter((a) => a.role === "citizen");
  const metrics = snapshot?.karen_metrics;
  const karensMetrics = snapshot?.karens_metrics ?? [];
  const endReason = metrics?.end_reason;

  const checkOverflow = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    setHasOverflowBelow(remaining > 18);
  }, []);

  useEffect(() => {
    checkOverflow();
    const timer = window.setTimeout(checkOverflow, 320);
    return () => window.clearTimeout(timer);
  }, [agents.length, expandedAgentId, checkOverflow]);

  useEffect(() => {
    window.addEventListener("resize", checkOverflow);
    return () => window.removeEventListener("resize", checkOverflow);
  }, [checkOverflow]);

  const scrollDown = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollBy({ top: 260, behavior: "smooth" });
  };

  return (
    <section className="relative flex h-full min-h-0 flex-col bg-slate-950/90 p-4">
      <div className="mb-2 flex shrink-0 items-center justify-between px-1 text-[11px] text-slate-400">
        <span className="font-semibold uppercase tracking-wider text-emerald-400">
          Private Mind Stack (Observer God-Mode Only)
        </span>
        <span>Zero thought leakage via MCP</span>
      </div>

      {/* Simulation End Banner */}
      {endReason && (
        <div
          className={`mb-3 flex shrink-0 items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
            endReason === "convinced"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : endReason === "rage_quit"
                ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                : "border-amber-500/40 bg-amber-500/10 text-amber-200"
          }`}
        >
          <div className="flex items-center gap-2">
            {endReason === "convinced" ? (
              <Award className="h-4 w-4 text-emerald-400" />
            ) : endReason === "rage_quit" ? (
              <Flame className="h-4 w-4 text-rose-400" />
            ) : (
              <Info className="h-4 w-4 text-amber-400" />
            )}
            <span>
              <strong>
                {karensMetrics.length > 1
                  ? `Simulation ended (${endReason.replace("_", " ")}).`
                  : endReason === "convinced"
                    ? `${metrics?.karen_name ?? "Karen"} was convinced!`
                    : endReason === "rage_quit"
                      ? `${metrics?.karen_name ?? "Karen"} rage-quit the chat!`
                      : "Reached max message limit."}
              </strong>{" "}
              Survived {metrics?.turns_survived ?? 0} turns ({metrics?.total_public_messages ?? 0}{" "}
              messages
              {karensMetrics.length > 1
                ? ` · ${karensMetrics.map((km) => `${km.karen_name}: ${km.conviction_score}% / anger ${km.anger_level}`).join(", ")}`
                : `, final conviction ${metrics?.conviction_score ?? 0}%`}
              ).
            </span>
          </div>
        </div>
      )}

      {agents.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-2xl border border-slate-800 bg-slate-900/70 p-6 text-center">
            <p className="text-sm font-semibold text-slate-100">Waiting for a /swarm session</p>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Run <code className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">/swarm start calm karen down with X people calming Y karens down</code> from Antigravity. Active agents, thinking states, and private thoughts will appear here live.
            </p>
          </div>
        </div>
      ) : (
        <LayoutGroup>
          {/* Pinned Karen Cards */}
          {karenAgents.length > 0 && (
            <div className="mb-4 shrink-0 space-y-3">
              {karenAgents.map((karenAgent) => (
                <AgentMindCard
                  key={karenAgent.agent_id}
                  agent={karenAgent}
                  isExpanded={expandedAgentId === karenAgent.agent_id}
                  onToggleExpand={() => toggleExpandedAgent(karenAgent.agent_id)}
                />
              ))}
            </div>
          )}

          {/* Scrollable Citizen Cards */}
          <motion.div
            ref={scrollContainerRef}
            layoutScroll
            onScroll={checkOverflow}
            className="custom-scrollbar relative flex-1 overflow-y-auto px-1 pt-2 pb-12 space-y-5"
          >
            {citizenAgents.map((agent) => (
              <AgentMindCard
                key={agent.agent_id}
                agent={agent}
                isExpanded={expandedAgentId === agent.agent_id}
                onToggleExpand={() => toggleExpandedAgent(agent.agent_id)}
              />
            ))}
          </motion.div>
        </LayoutGroup>
      )}

      {/* Anchored Scroll-Down Button */}
      {hasOverflowBelow && (
        <button
          type="button"
          onClick={scrollDown}
          aria-label="Scroll down agent cards"
          className="absolute bottom-4 left-1/2 z-20 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-slate-700 bg-slate-900/95 text-slate-200 shadow-lg transition hover:border-emerald-500 hover:text-emerald-300 cursor-pointer"
        >
          <ArrowDown className="h-4 w-4" />
        </button>
      )}
    </section>
  );
}
