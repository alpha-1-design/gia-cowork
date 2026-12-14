import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Target, Plus, Pause, Play, Trash2, ChevronDown, ChevronRight,
  AlertCircle, CheckCircle, ListTodo, Settings2,
} from 'lucide-react';
import { useAutonomyStore, type Goal } from '../store/useAutonomyStore';
import { useGiaStore } from '../store/useGiaStore';
import { autonomousAgent } from '../services/autonomy/AutonomousAgent';

const PRIORITY_COLORS: Record<string, string> = {
  critical: '#ef4444',
  high: '#f59e0b',
  medium: '#3b82f6',
  low: '#6b7280',
};

const STATUS_ICONS: Record<string, React.ReactNode> = {
  active: <div className="w-2 h-2 rounded-full bg-emerald-500" />,
  paused: <Pause size={12} className="text-amber-500" />,
  completed: <CheckCircle size={12} className="text-emerald-500" />,
  failed: <AlertCircle size={12} className="text-red-500" />,
};

function GoalCard({ goal }: { goal: Goal }) {
  const [expanded, setExpanded] = useState(false);
  const plans = useAutonomyStore(s => s.plans);
  const getGoalReflections = useAutonomyStore(s => s.getGoalReflections);
  const plan = plans.find(p => p.id === goal.planId);
  const reflections = getGoalReflections(goal.id);

  return (
    <motion.div
      layout
      className="rounded-xl border overflow-hidden"
      style={{ borderColor: 'var(--gia-border)', background: 'var(--gia-surface)' }}
    >
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center gap-3 px-3 py-2.5 text-left"
      >
        {expanded ? <ChevronDown size={14} style={{ color: 'var(--gia-muted)' }} /> : <ChevronRight size={14} style={{ color: 'var(--gia-muted)' }} />}
        <div className="w-2 h-2 rounded-full shrink-0" style={{ background: PRIORITY_COLORS[goal.priority] }} />
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium truncate" style={{ color: 'var(--gia-text)' }}>{goal.title}</div>
          <div className="text-[10px] mt-0.5" style={{ color: 'var(--gia-muted-2)' }}>
            {goal.progress}% · {goal.status}
          </div>
        </div>
        <div className="flex items-center gap-1">
          {STATUS_ICONS[goal.status]}
          <span className="text-[10px] uppercase px-1.5 py-0.5 rounded" style={{ background: `${PRIORITY_COLORS[goal.priority]}22`, color: PRIORITY_COLORS[goal.priority] }}>
            {goal.priority}
          </span>
        </div>
      </button>

      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="px-3 pb-3 space-y-2 border-t" style={{ borderColor: 'var(--gia-border)' }}>
              <p className="text-[11px] pt-2" style={{ color: 'var(--gia-muted)' }}>{goal.description}</p>

              <div className="flex gap-1.5">
                {goal.status === 'active' ? (
                  <button
                    onClick={(e) => { e.stopPropagation(); useAutonomyStore.getState().setGoalStatus(goal.id, 'paused'); }}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium"
                    style={{ background: 'var(--gia-surface-2)', color: 'var(--gia-muted)' }}
                  >
                    <Pause size={10} /> Pause
                  </button>
                ) : goal.status === 'paused' ? (
                  <button
                    onClick={(e) => { e.stopPropagation(); useAutonomyStore.getState().setGoalStatus(goal.id, 'active'); }}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium"
                    style={{ background: 'var(--gia-surface-2)', color: 'var(--gia-muted)' }}
                  >
                    <Play size={10} /> Resume
                  </button>
                ) : null}
                <button
                  onClick={(e) => { e.stopPropagation(); useAutonomyStore.getState().removeGoal(goal.id); }}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium text-red-500"
                  style={{ background: 'var(--gia-surface-2)' }}
                >
                  <Trash2 size={10} /> Remove
                </button>
              </div>

              {plan && plan.steps.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--gia-muted-2)' }}>Steps</div>
                  {plan.steps.map((step, i) => {
                    const icon = step.status === 'completed' ? '✅' : step.status === 'in_progress' ? '⏳' : step.status === 'failed' ? '❌' : '⬜';
                    return (
                      <div key={step.id} className="flex items-start gap-2 text-[11px] px-1 py-0.5">
                        <span>{icon}</span>
                        <span style={{ color: step.status === 'completed' ? 'var(--gia-muted-2)' : 'var(--gia-text)' }}>
                          {i + 1}. {step.description}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {reflections.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--gia-muted-2)' }}>Reflections</div>
                  {reflections.slice(0, 3).map(r => (
                    <div key={r.id} className="flex items-start gap-2 text-[10px] px-1 py-0.5" style={{ color: 'var(--gia-muted)' }}>
                      <span>{r.outcome === 'success' ? '✅' : r.outcome === 'failure' ? '❌' : '⚠️'}</span>
                      <span>{r.assessment}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function scheduleLabel(goal: Goal): string {
  const tag = goal.tags.find((t) => t.startsWith('every:'));
  if (!tag) return 'When you run it';
  if (tag.endsWith('15m')) return 'Every 15 minutes';
  if (tag.endsWith('1h')) return 'Every hour';
  if (tag.endsWith('1d')) return 'Every day';
  return 'On a timer';
}

function FlowBoard({ goal, onRun }: { goal: Goal; onRun: () => void }) {
  const plan = useAutonomyStore((s) => s.plans.find((p) => p.goalId === goal.id));
  const steps = plan?.steps ?? [];
  const nodes: { key: string; kind: string; label: string; hot: boolean }[] = [
    { key: 'trigger', kind: 'Trigger', label: scheduleLabel(goal), hot: true },
    ...steps.map((step) => ({
      key: step.id,
      kind: 'Step',
      label: step.description,
      hot: step.status === 'in_progress' || step.status === 'completed',
    })),
    { key: 'done', kind: 'End', label: goal.status === 'completed' ? 'Finished' : 'Waiting', hot: goal.status === 'completed' },
  ];

  return (
    <div className="pt-2">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="min-w-0">
          <p className="text-[13px] font-medium truncate" style={{ color: 'var(--gia-text)' }}>{goal.title}</p>
          <p className="text-[10px] truncate" style={{ color: 'var(--gia-muted)' }}>{goal.progress}% · {goal.status}</p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button type="button" onClick={onRun} className="text-[10px] px-2 py-1 rounded-md inline-flex items-center gap-1" style={{ border: '1px solid var(--gia-border)', color: 'var(--gia-text)' }}>
            <Play size={10} /> Run next
          </button>
          {goal.status === 'active' ? (
            <button type="button" onClick={() => useAutonomyStore.getState().setGoalStatus(goal.id, 'paused')} className="text-[10px] px-2 py-1 rounded-md" style={{ border: '1px solid var(--gia-border)', color: 'var(--gia-muted)' }}>Pause</button>
          ) : goal.status === 'paused' ? (
            <button type="button" onClick={() => useAutonomyStore.getState().setGoalStatus(goal.id, 'active')} className="text-[10px] px-2 py-1 rounded-md" style={{ border: '1px solid var(--gia-border)', color: 'var(--gia-text)' }}>Resume</button>
          ) : null}
          <button type="button" onClick={() => useAutonomyStore.getState().removeGoal(goal.id)} className="text-[10px] px-2 py-1 rounded-md" style={{ border: '1px solid var(--gia-border)', color: '#f87171' }} aria-label="Remove flow">
            <Trash2 size={10} />
          </button>
        </div>
      </div>
      <div className="overflow-x-auto pb-2">
        <div className="flex items-stretch min-w-max">
          {nodes.map((node, i) => (
            <React.Fragment key={node.key}>
              {i > 0 && <div className="w-6 self-center h-px shrink-0" style={{ background: 'var(--gia-border-2)' }} />}
              <div
                className="w-[148px] rounded-lg px-2.5 py-2"
                style={{
                  background: 'color-mix(in srgb, var(--gia-surface) 78%, transparent)',
                  border: `1px solid ${node.hot ? 'var(--gia-border-2)' : 'var(--gia-border)'}`,
                  backdropFilter: 'blur(10px)',
                }}
              >
                <p className="text-[9px] uppercase tracking-wider" style={{ color: 'var(--gia-muted-2)' }}>{node.kind}</p>
                <p className="text-[11px] leading-snug mt-1" style={{ color: 'var(--gia-text)' }}>{node.label}</p>
              </div>
            </React.Fragment>
          ))}
        </div>
      </div>
      {goal.description && (
        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--gia-muted)' }}>{goal.description}</p>
      )}
    </div>
  );
}

export default function AutonomyModule() {
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');
  const [every, setEvery] = useState<'off' | '15m' | '1h' | '1d'>('off');
  const [creating, setCreating] = useState(false);

  const { goals, config, setConfig, getActiveGoals } = useAutonomyStore();
  const activeGoals = getActiveGoals();
  const completedGoals = goals.filter(g => g.status === 'completed' || g.status === 'failed');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = goals.find(g => g.id === selectedId) ?? activeGoals[0] ?? goals[0] ?? null;

  React.useEffect(() => {
    if (!config.enabled) return;
    const tick = window.setInterval(() => {
      const now = Date.now();
      const due = useAutonomyStore.getState().goals.some((g) => {
        if (g.status !== 'active') return false;
        const everyTag = g.tags.find((t) => t.startsWith('every:'));
        if (!everyTag) return false;
        const ms = everyTag.endsWith('15m') ? 15 * 60_000 : everyTag.endsWith('1h') ? 3_600_000 : everyTag.endsWith('1d') ? 86_400_000 : 0;
        return ms > 0 && now - g.updated >= ms;
      });
      if (due) void autonomousAgent.processNextActionableStep();
    }, 30_000);
    return () => window.clearInterval(tick);
  }, [config.enabled]);

  const handleCreate = async () => {
    if (!title.trim()) return;
    setCreating(true);
    try {
      const id = await autonomousAgent.createGoal(title, description, priority);
      if (every !== 'off') useAutonomyStore.getState().updateGoal(id, { tags: [`every:${every}`] });
      setTitle('');
      setDescription('');
      setEvery('off');
      setShowCreate(false);
    } catch (e) {
      console.error('Failed to create goal:', e);
      useGiaStore.getState().addNotification('Failed to create goal');
    }
    setCreating(false);
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2 shrink-0">
        <div className="flex items-center gap-2">
          <Target size={16} className="text-emerald-500" />
          <h2 className="text-sm font-semibold" style={{ color: 'var(--gia-text)' }}>Autonomy</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setConfig({ enabled: !config.enabled })}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[10px] font-semibold transition-all ${
              config.enabled ? 'text-emerald-500' : 'text-zinc-500'
            }`}
            style={{ background: config.enabled ? 'rgba(52,211,153,0.1)' : 'var(--gia-surface-2)', border: '1px solid var(--gia-border)' }}
          >
            <Play size={10} />
            {config.enabled ? 'ON' : 'OFF'}
          </button>
          <button
            onClick={() => setShowCreate(!showCreate)}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[10px] font-semibold"
            style={{ background: 'rgba(168,85,247,0.15)', color: '#a855f7', border: '1px solid rgba(168,85,247,0.3)' }}
          >
            <Plus size={12} /> New Goal
          </button>
        </div>
      </div>

      <AnimatePresence>
        {showCreate && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden shrink-0"
          >
            <div className="mx-3 mb-2 p-3 rounded-xl space-y-2" style={{ background: 'var(--gia-surface-2)', border: '1px solid var(--gia-border)' }}>
              <input
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="Goal title..."
                className="w-full text-[12px] bg-transparent outline-none px-2 py-1.5 rounded-lg"
                style={{ background: 'var(--gia-surface)', color: 'var(--gia-text)', border: '1px solid var(--gia-border)' }}
              />
              <textarea
                value={description}
                onChange={e => setDescription(e.target.value)}
                placeholder="Describe what you want GIA to achieve..."
                rows={3}
                className="w-full text-[11px] bg-transparent outline-none px-2 py-1.5 rounded-lg resize-none"
                style={{ background: 'var(--gia-surface)', color: 'var(--gia-text)', border: '1px solid var(--gia-border)' }}
              />
              <div className="flex gap-2">
                <select
                  value={priority}
                  onChange={e => setPriority(e.target.value as typeof priority)}
                  className="text-[10px] px-2 py-1 rounded-lg outline-none"
                  style={{ background: 'var(--gia-surface)', color: 'var(--gia-text)', border: '1px solid var(--gia-border)' }}
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
                <select
                  value={every}
                  onChange={e => setEvery(e.target.value as typeof every)}
                  className="text-[10px] px-2 py-1 rounded-lg outline-none"
                  style={{ background: 'var(--gia-surface)', color: 'var(--gia-text)', border: '1px solid var(--gia-border)' }}
                  aria-label="Repeat"
                >
                  <option value="off">Once</option>
                  <option value="15m">Every 15 min</option>
                  <option value="1h">Hourly</option>
                  <option value="1d">Daily</option>
                </select>
                <button
                  onClick={handleCreate}
                  disabled={creating || !title.trim()}
                  className="flex-1 text-[11px] font-semibold py-1.5 rounded-lg text-white disabled:opacity-50"
                  style={{ background: creating ? 'var(--gia-muted-2)' : '#a855f7' }}
                >
                  {creating ? 'Creating...' : 'Create Goal'}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex-1 overflow-y-auto px-3 pb-4">
        {selected ? (
          <FlowBoard
            goal={selected}
            onRun={() => { void autonomousAgent.processNextActionableStep(); }}
          />
        ) : (
          <div className="flex flex-col items-center justify-center py-10 gap-2">
            <Target size={24} style={{ color: 'var(--gia-muted-2)' }} />
            <p className="text-[12px]" style={{ color: 'var(--gia-text)' }}>No flows yet</p>
            <p className="text-[11px] max-w-[260px] text-center leading-relaxed" style={{ color: 'var(--gia-muted)' }}>
              A flow is a trigger, then the steps she will take. Turn Autonomy on and she runs the next step herself.
            </p>
          </div>
        )}

        {goals.length > 1 && (
          <div className="flex flex-wrap gap-1.5 mt-2">
            {goals.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setSelectedId(g.id)}
                className="text-[10px] px-2 py-1 rounded-md truncate max-w-[160px]"
                style={{
                  background: g.id === selected?.id ? 'var(--gia-surface-3)' : 'transparent',
                  color: 'var(--gia-text)',
                  border: '1px solid var(--gia-border)',
                }}
              >
                {g.title}
              </button>
            ))}
          </div>
        )}

        {completedGoals.length > 0 && selected && selected.status !== 'completed' && selected.status !== 'failed' && (
          <p className="text-[10px] mt-3" style={{ color: 'var(--gia-muted-2)' }}>{completedGoals.length} finished</p>
        )}
      </div>

      <div className="px-3 py-2 border-t shrink-0" style={{ borderColor: 'var(--gia-border)', background: 'var(--gia-surface)' }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-[10px]" style={{ color: 'var(--gia-muted-2)' }}>
            <Settings2 size={10} />
            Proactiveness
          </div>
          <input
            type="range"
            min="0"
            max="100"
            value={Math.round(config.proactivenessLevel * 100)}
            onChange={e => setConfig({ proactivenessLevel: parseInt(e.target.value) / 100 })}
            className="w-24 h-1 rounded-full"
            style={{ accentColor: '#a855f7' }}
          />
          <span className="text-[10px] font-medium" style={{ color: 'var(--gia-text)' }}>
            {Math.round(config.proactivenessLevel * 100)}%
          </span>
        </div>
      </div>
    </div>
  );
}
