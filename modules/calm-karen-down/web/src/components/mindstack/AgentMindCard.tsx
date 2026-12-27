import { ChevronDown, Sparkles } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { UiAgentSummary } from "../../types/simulation";
import { ThoughtDrawer } from "./ThoughtDrawer";

interface AgentMindCardProps {
  agent: UiAgentSummary;
  isExpanded: boolean;
  onToggleExpand: () => void;
}

export function AgentMindCard({ agent, isExpanded, onToggleExpand }: AgentMindCardProps) {
  const isActive =
    agent.status === "READING" || agent.status === "THINKING" || agent.status === "TYPING";
  const isKaren = agent.role === "karen";

  const borderAndGlow = isActive
    ? isKaren
      ? "border-rose-300 bg-white shadow-[0_10px_24px_-8px_rgba(244,63,94,0.22)] ring-1 ring-rose-200"
      : "border-emerald-300 bg-white shadow-[0_10px_24px_-8px_rgba(16,185,129,0.2)] ring-1 ring-emerald-200"
    : isExpanded
      ? "border-slate-300 bg-white shadow-sm"
      : "border-slate-200 bg-white shadow-none";

  const targetOpacity = isActive || isExpanded ? 1 : 0.72;
  const targetY = isActive ? -4 : 0;

  return (
    <motion.div
      layout="position"
      initial={false}
      animate={{
        y: targetY,
        opacity: targetOpacity,
      }}
      transition={{
        layout: { type: "spring", stiffness: 360, damping: 32 },
        y: { type: "spring", stiffness: 420, damping: 28 },
        opacity: { duration: 0.2 },
      }}
      className={`relative rounded-2xl border transition-colors duration-200 ${borderAndGlow}`}
    >
      {/* Compact Overview Bar */}
      <div className="flex items-center gap-3 px-4 py-3 pb-4">
        <div
          className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white shadow-2xs"
          style={{ backgroundColor: agent.avatar_color }}
        >
          {agent.name.slice(0, 2).toUpperCase()}
          {isActive && (
            <span className="absolute -right-0.5 -top-0.5 flex h-3 w-3">
              <span
                className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${
                  isKaren ? "bg-rose-400" : "bg-emerald-400"
                }`}
              />
              <span
                className={`relative inline-flex h-3 w-3 rounded-full ${
                  isKaren ? "bg-rose-500" : "bg-emerald-500"
                }`}
              />
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-slate-900">{agent.name}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                isKaren
                  ? "bg-rose-50 text-rose-700 border border-rose-200"
                  : "bg-slate-100 text-slate-600 border border-slate-200"
              }`}
            >
              {isKaren ? "Karen" : agent.tactic_name}
            </span>

            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                agent.status === "READING"
                  ? "bg-cyan-50 text-cyan-700 border border-cyan-200"
                  : agent.status === "THINKING"
                    ? "bg-amber-50 text-amber-700 border border-amber-200"
                    : agent.status === "TYPING"
                      ? "bg-sky-50 text-sky-700 border border-sky-200"
                      : "bg-slate-100 text-slate-500"
              }`}
            >
              {isActive && <Sparkles className="h-2.5 w-2.5 animate-pulse" />}
              {agent.status}
            </span>
          </div>

          <p className="mt-1 truncate text-xs text-slate-600">
            <span className="font-medium text-slate-400">Thoughts: </span>
            {agent.thought_preview}
          </p>
        </div>

        <div className="shrink-0 text-right font-mono text-[11px] text-slate-500">
          {agent.thoughts.length} {agent.thoughts.length === 1 ? "entry" : "entries"}
        </div>
      </div>

      {/* Expandable Deep-Dive Thought Drawer */}
      <AnimatePresence initial={false}>
        {isExpanded && (
          <motion.div
            key="drawer"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden rounded-b-2xl"
          >
            <ThoughtDrawer
              drawerTitle={agent.drawer_title}
              archetypeLabel={agent.archetype_label}
              isKaren={isKaren}
              thoughts={agent.thoughts}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Centered Bottom Clickable Green Downward Chevron */}
      <button
        type="button"
        onClick={onToggleExpand}
        aria-label={isExpanded ? `Collapse ${agent.name} thoughts` : `Expand ${agent.name} thoughts`}
        title={isExpanded ? "Collapse thought drawer" : `Open ${agent.drawer_title}`}
        className="absolute -bottom-3 left-1/2 z-10 flex h-6 w-12 -translate-x-1/2 items-center justify-center rounded-full border border-emerald-300 bg-white text-emerald-600 shadow-xs transition hover:border-emerald-500 hover:bg-emerald-50 hover:text-emerald-700 cursor-pointer"
      >
        <motion.span
          animate={{ rotate: isExpanded ? 180 : 0 }}
          transition={{ duration: 0.22 }}
          className="flex items-center justify-center"
        >
          <ChevronDown className="h-4 w-4 stroke-[2.6]" />
        </motion.span>
      </button>
    </motion.div>
  );
}
