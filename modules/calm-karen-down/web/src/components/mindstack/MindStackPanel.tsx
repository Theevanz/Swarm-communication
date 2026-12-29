import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  Award,
  ChevronLeft,
  ChevronRight,
  Flame,
  Info,
  Pause,
  Play,
  SkipForward,
} from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import { useSimulation } from "../../context/SimulationContext";
import { AgentMindCard } from "./AgentMindCard";

interface MindStackPanelProps {
  embed?: boolean;
}

export function MindStackPanel({ embed = false }: MindStackPanelProps) {
  const {
    snapshot,
    expandedAgentId,
    toggleExpandedAgent,
    isReplay,
    replayLoading,
    replayError,
    replayFrames,
    replayIndex,
    replayPlaying,
    replaySpeed,
    toggleReplayPlay,
    replayPrev,
    replayNext,
    replaySeek,
    replayJumpEnd,
    setReplaySpeed,
  } = useSimulation();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [hasOverflowBelow, setHasOverflowBelow] = useState(false);

  const agents = snapshot?.agents ?? [];
  const karenAgents = agents.filter((a) => a.role === "karen");
  const citizenAgents = agents.filter((a) => a.role === "citizen");
  const metrics = snapshot?.karen_metrics;
  const karensMetrics = snapshot?.karens_metrics ?? [];
  const endReason = metrics?.end_reason;
  const activeFrame =
    isReplay && replayFrames.length > 0 ? replayFrames[replayIndex] ?? null : null;
  const isAtFinalFrame =
    !isReplay || replayFrames.length === 0 || replayIndex >= replayFrames.length - 1;
  const showScrubberBar =
    isReplay && replayFrames.length > 1 && (replayPlaying || !isAtFinalFrame);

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
    <section className="relative flex h-full min-h-0 flex-col bg-slate-50 p-4">
      {embed ? (
        <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold tracking-tight text-slate-900">
              How They Think
            </span>
            {isReplay && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">
                Static Replay
              </span>
            )}
            {isReplay && replayFrames.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={toggleReplayPlay}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-slate-900 px-2 text-[10px] font-semibold text-white hover:bg-slate-800 cursor-pointer"
                >
                  {replayPlaying ? (
                    <>
                      <Pause className="h-2.5 w-2.5" /> Pause
                    </>
                  ) : (
                    <>
                      <Play className="h-2.5 w-2.5" /> Replay
                    </>
                  )}
                </button>
                {(replayPlaying || !isAtFinalFrame) && (
                  <button
                    type="button"
                    onClick={replayJumpEnd}
                    className="inline-flex h-6 items-center rounded-md border border-slate-200 bg-white px-2 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Final State
                  </button>
                )}
              </>
            )}
          </div>
          <span className="truncate text-[11px] text-slate-500">
            Each bot&apos;s reasoning — deciding whether to reply or stay quiet
          </span>
        </div>
      ) : (
        <div className="mb-2 flex shrink-0 items-center justify-between px-1 text-[11px] text-slate-500">
          <div className="flex items-center gap-2">
            <span className="font-semibold uppercase tracking-wider text-emerald-700">
              Private Mind Stack (Observer God-Mode Only)
            </span>
            {isReplay && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">
                Static Replay
              </span>
            )}
            {isReplay && replayFrames.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={toggleReplayPlay}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-slate-900 px-2 text-[10px] font-semibold text-white hover:bg-slate-800 cursor-pointer"
                >
                  {replayPlaying ? (
                    <>
                      <Pause className="h-2.5 w-2.5" /> Pause
                    </>
                  ) : (
                    <>
                      <Play className="h-2.5 w-2.5" /> Replay
                    </>
                  )}
                </button>
                {(replayPlaying || !isAtFinalFrame) && (
                  <button
                    type="button"
                    onClick={replayJumpEnd}
                    className="inline-flex h-6 items-center rounded-md border border-slate-200 bg-white px-2 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Final State
                  </button>
                )}
              </>
            )}
          </div>
          <span>Zero thought leakage via MCP</span>
        </div>
      )}

      {/* Simulation End Banner */}
      {endReason && (
        <div
          className={`mb-3 flex shrink-0 items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
            endReason === "convinced"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : endReason === "rage_quit"
                ? "border-rose-200 bg-rose-50 text-rose-800"
                : "border-amber-200 bg-amber-50 text-amber-800"
          }`}
        >
          <div className="flex items-center gap-2">
            {endReason === "convinced" ? (
              <Award className="h-4 w-4 text-emerald-600" />
            ) : endReason === "rage_quit" ? (
              <Flame className="h-4 w-4 text-rose-600" />
            ) : (
              <Info className="h-4 w-4 text-amber-600" />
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

      {isReplay && replayLoading ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="rounded-2xl border border-slate-200 bg-white px-6 py-4 text-xs text-slate-500 shadow-2xs">
            Loading static replay...
          </div>
        </div>
      ) : isReplay && (replayError || replayFrames.length === 0) ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-2xs">
            <p className="text-sm font-semibold text-slate-900">
              {replayError ? "Failed to load replay" : "Pre-patch run — mind state not recorded"}
            </p>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              {replayError ? (
                replayError
              ) : (
                <>
                  This older Calm Karen Down run only recorded public bulletin messages. You can
                  read the full chat on the right; runs started after the logging patch will replay
                  every thought, status, and meter update statically.
                </>
              )}
            </p>
          </div>
        </div>
      ) : agents.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-2xs">
            <p className="text-sm font-semibold text-slate-900">
              {embed ? "No live bot thoughts yet" : "Waiting for a /swarm session"}
            </p>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              {embed ? (
                <>
                  Start a Calm Karen Down session to watch each bot&apos;s private reasoning as it
                  decides whether to reply or stay quiet.
                </>
              ) : (
                <>
                  Run{" "}
                  <code className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 font-mono text-emerald-700">
                    /swarm start calm karen down with X people calming Y karens down
                  </code>{" "}
                  from Antigravity. Active agents, thinking states, and private thoughts will appear
                  here live.
                </>
              )}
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
          className={`absolute left-1/2 z-20 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-700 shadow-md transition hover:border-emerald-500 hover:text-emerald-700 cursor-pointer ${
            showScrubberBar ? "bottom-20" : "bottom-4"
          }`}
        >
          <ArrowDown className="h-4 w-4" />
        </button>
      )}

      {/* Static Replay Controls Bar (only shown while playing or scrubbed away from final state) */}
      {showScrubberBar && (
        <div className="mt-2 flex shrink-0 flex-col gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={replayPrev}
                disabled={replayIndex <= 0}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                title="Previous step"
                aria-label="Previous step"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={toggleReplayPlay}
                disabled={replayFrames.length <= 1}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-slate-900 px-2.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                title={replayPlaying ? "Pause replay" : "Play replay"}
              >
                {replayPlaying ? (
                  <>
                    <Pause className="h-3 w-3" /> Pause
                  </>
                ) : (
                  <>
                    <Play className="h-3 w-3" /> Play
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={replayNext}
                disabled={replayIndex >= replayFrames.length - 1}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                title="Next step"
                aria-label="Next step"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={replayJumpEnd}
                disabled={replayIndex >= replayFrames.length - 1}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                title="Jump to end"
                aria-label="Jump to end"
              >
                <SkipForward className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="min-w-0 flex-1 truncate px-1 text-[11px] text-slate-600">
              <span className="font-mono font-semibold text-slate-900">
                {replayIndex + 1}/{replayFrames.length}
              </span>
              {activeFrame?.label ? ` · ${activeFrame.label}` : ""}
            </div>

            <div className="inline-flex overflow-hidden rounded-md border border-slate-200 bg-slate-50">
              {[1, 2, 4].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => setReplaySpeed(spd)}
                  className={`px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer ${
                    replaySpeed === spd
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>

          <input
            type="range"
            min={0}
            max={Math.max(0, replayFrames.length - 1)}
            value={replayIndex}
            onChange={(e) => replaySeek(Number(e.target.value))}
            aria-label="Replay timeline scrubber"
            className="h-1.5 w-full cursor-pointer accent-slate-900"
          />
        </div>
      )}
    </section>
  );
}
