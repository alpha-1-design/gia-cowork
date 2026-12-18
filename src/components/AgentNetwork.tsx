import React, { useMemo } from 'react';
import { useNexusStore } from '../store/useNexusStore';

/**
 * AgentNetwork — the swarm as a picture instead of a list.
 *
 * Each agent is a dot; colour is status, and the ring shows activity.
 * Lines are decorative topology between the agents in the current run, so
 * you can see the shape of the work at a glance: how many lanes are live,
 * which one is stuck, and where the result is converging.
 */
export const AgentNetwork: React.FC = () => {
  const run = useNexusStore(s => s.activeRun);

  const nodes = useMemo(() => {
    if (!run) return [];
    return run.agents.map((a, i) => ({
      ...a,
      // Deterministic layout on a circle so the graph is stable between
      // renders and doesn't jump every time an agent streams a thought.
      angle: (Math.PI * 2 * i) / Math.max(run.agents.length, 1),
      index: i,
    }));
  }, [run]);

  if (!run) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-center px-6" style={{ color: 'var(--gia-muted-2)' }}>
        <div className="text-[11px]">No swarm running</div>
        <div className="text-[10px] max-w-xs">Dispatch a task to two or more agents and their lanes will appear here as a live network.</div>
      </div>
    );
  }

  const statusColor = (status: string) => {
    switch (status) {
      case 'running': return '#3b82f6';
      case 'spawning': return '#a855f7';
      case 'completed': return '#22c55e';
      case 'failed': return '#ef4444';
      default: return 'var(--gia-muted-2)';
    }
  };

  const size = 220;
  const cx = size / 2;
  const cy = size / 2;
  const radius = 74;

  return (
    <div className="flex flex-col items-center justify-center h-full gap-3 p-4" style={{ background: 'var(--gia-bg)' }}>
      <div className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--gia-muted)' }}>
        {run.agents.length} lane{run.agents.length === 1 ? '' : 's'} · {run.synthesizing ? 'synthesising' : run.finishedAt ? 'complete' : 'running'}
      </div>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="max-w-full">
        {/* spokes */}
        {nodes.map((n, i) => (
          <line key={`spoke-${n.id}`} x1={cx} y1={cy} x2={cx + Math.cos(n.angle) * radius} y2={cy + Math.sin(n.angle) * radius}
            stroke="var(--gia-border)" strokeWidth={1} strokeDasharray="3 3" />
        ))}
        {/* ring connecting the lanes */}
        <circle cx={cx} cy={cy} r={radius} fill="none" stroke="var(--gia-border)" strokeWidth={1} />
        {nodes.map(n => {
          const x = cx + Math.cos(n.angle) * radius;
          const y = cy + Math.sin(n.angle) * radius;
          const color = statusColor(n.status);
          return (
            <g key={n.id}>
              <circle cx={x} cy={y} r={n.status === 'running' ? 13 : 10} fill={color} opacity={0.9} />
              {n.status === 'running' && (
                <circle cx={x} cy={y} r={18} fill="none" stroke={color} strokeWidth={1.5} opacity={0.45}>
                  <animate attributeName="r" from={16} to={24} dur="1.4s" repeatCount="indefinite" />
                  <animate attributeName="opacity" from={0.5} to={0} dur="1.4s" repeatCount="indefinite" />
                </circle>
              )}
              <text x={x} y={y + 3} textAnchor="middle" fontSize={8} fill="#0b0b0d" fontWeight="600">{n.index + 1}</text>
            </g>
          );
        })}
        {/* centre node = the synthesis */}
        <circle cx={cx} cy={cy} r={16} fill="var(--gia-surface-3)" stroke="var(--gia-border)" strokeWidth={1} />
        <text x={cx} y={cy + 3} textAnchor="middle" fontSize={9} fill="var(--gia-text)">◈</text>
      </svg>
      <div className="w-full max-w-xs flex flex-col gap-1">
        {nodes.map(n => (
          <div key={n.id} className="flex items-center gap-2 text-[10px]">
            <span className="w-2 h-2 rounded-full" style={{ background: statusColor(n.status) }} />
            <span className="flex-1 truncate" style={{ color: 'var(--gia-text)' }}>{n.name}</span>
            <span className="truncate" style={{ color: 'var(--gia-muted-2)' }}>{n.currentActivity || n.status}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

export default AgentNetwork;