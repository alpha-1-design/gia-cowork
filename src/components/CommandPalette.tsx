import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  MessageSquare, Search, Globe, Brain, Hand,
  FolderOpen, Download, Upload, Eraser, Terminal, Settings, Wrench,
  MessageCircle, PenLine, BarChart3, ClipboardList, Wifi, StickyNote, Hammer, EyeOff, Package
} from 'lucide-react';
import { useGiaStore, type Module } from '../store/useGiaStore';
import { exportBrainToFile, importBrainFromFile } from '../services/BrainExport';
import { togglePresenterMode, presenterSupported } from '../services/PresenterMode';

interface Action {
  id: string;
  label: string;
  description: string;
  icon: React.ReactNode;
  category: string;
  execute: () => void;
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate?: (action: string) => void;
}

const CommandPalette: React.FC<CommandPaletteProps> = ({ isOpen, onClose, onNavigate }) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const hiddenModules = useGiaStore((s) => s.hiddenModules);

  const iconStyle = { width: 15, height: 15 };

  // Maps a command's id to the module it switches to, so hidden modules
  // (Settings > Modules) drop out of the palette the same way they drop
  // out of the nav dropdown -- otherwise hiding a module there would be
  // pointless, since Cmd+K would still get you to it.
  const MODULE_COMMAND_IDS: Partial<Record<string, Module>> = {
    'module-analyst': 'analyst',
    'module-planner': 'planner',
    'module-build': 'build',
    'module-deliverables': 'deliverables',
  };

  const actions: Action[] = [
    { id: 'new-chat', label: 'New Chat', description: 'Start a fresh conversation', icon: <MessageSquare {...iconStyle} />, category: 'Chat', execute: () => { const s = useGiaStore.getState(); s.setModule('chat'); s.createSession(); onClose(); } },
    { id: 'module-chat', label: 'Switch to Chat', description: 'Go to Chat module', icon: <MessageCircle {...iconStyle} />, category: 'Navigation', execute: () => { useGiaStore.getState().setModule('chat'); onClose(); } },
    { id: 'module-build', label: 'Switch to Build', description: 'Go to Build module — scaffold apps with live preview', icon: <Hammer {...iconStyle} />, category: 'Navigation', execute: () => { useGiaStore.getState().setModule('build'); onClose(); } },
    { id: 'module-deliverables', label: 'Switch to Deliverables', description: 'Browse pages, diagrams and documents GIA has produced', icon: <Package {...iconStyle} />, category: 'Navigation', execute: () => { useGiaStore.getState().setModule('deliverables'); onClose(); } },
    { id: 'module-writer', label: 'Write in this chat', description: 'Draft here. There is no separate Writer room.', icon: <PenLine {...iconStyle} />, category: 'Chat', execute: () => { const s = useGiaStore.getState(); s.setModule('chat'); s.setSkill('gia-writer'); s.addNotification('Writing in this chat.'); onClose(); } },
    { id: 'module-analyst', label: 'Switch to Analyst', description: 'Go to Analyst module', icon: <BarChart3 {...iconStyle} />, category: 'Navigation', execute: () => { useGiaStore.getState().setModule('analyst'); onClose(); } },
    { id: 'module-planner', label: 'Switch to Planner', description: 'Go to Planner module', icon: <ClipboardList {...iconStyle} />, category: 'Navigation', execute: () => { useGiaStore.getState().setModule('planner'); onClose(); } },
    { id: 'module-settings', label: 'Open Settings', description: 'Go to Settings module', icon: <Settings {...iconStyle} />, category: 'Navigation', execute: () => { useGiaStore.getState().setModule('settings'); onClose(); } },
    { id: 'toggle-websearch', label: 'Toggle Web Search', description: 'Enable or disable web search capability', icon: <Globe {...iconStyle} />, category: 'Tools', execute: () => { const s = useGiaStore.getState(); s.setWebSearch(!s.webSearch); s.addNotification(`Web search ${s.webSearch ? 'disabled' : 'enabled'}`); onClose(); } },
    { id: 'toggle-thinking', label: 'Toggle Extended Thinking', description: 'Show GIA\'s internal reasoning process', icon: <Brain {...iconStyle} />, category: 'Tools', execute: () => { const s = useGiaStore.getState(); s.setExtThinking(!s.extThinking); s.addNotification(`Extended thinking ${s.extThinking ? 'disabled' : 'enabled'}`); onClose(); } },
    { id: 'toggle-hands-off', label: 'Toggle Hands-Off Mode', description: 'Let GIA execute tools without asking', icon: <Hand {...iconStyle} />, category: 'Tools', execute: () => { const s = useGiaStore.getState(); s.setHandsOff(!s.handsOff); s.addNotification(`Hands-off ${s.handsOff ? 'disabled' : 'enabled'}`); onClose(); } },
    { id: 'terminal', label: 'Open Terminal', description: 'Run real commands in the host shell', icon: <Terminal {...iconStyle} />, category: 'System', execute: () => { void onNavigate?.('terminal-panel'); onClose(); } },
    { id: 'model-provider', label: 'Switch Model & Provider', description: 'Connect a provider or choose a model', icon: <Wrench {...iconStyle} />, category: 'System', execute: () => { const s = useGiaStore.getState(); s.setModule('chat'); s.setShowModelSwitcher(true); onClose(); } },
    { id: 'pick-folder', label: 'Pick Project Folder', description: 'Select a local folder for file access', icon: <FolderOpen {...iconStyle} />, category: 'Files', execute: () => { import('../services/DesktopFS').then(m => m.default.pickDirectory().then(r => { if (r) useGiaStore.getState().addNotification(`Project folder: ${r.name}`); })); onClose(); } },
    { id: 'export-brain', label: 'Export Brain', description: 'Download GIA memories as JSON', icon: <Download {...iconStyle} />, category: 'Files', execute: () => { try { exportBrainToFile(); useGiaStore.getState().addNotification('Brain exported'); } catch { useGiaStore.getState().addNotification('Export failed'); } onClose(); } },
    { id: 'import-brain', label: 'Import Brain', description: 'Restore GIA from a brain export file', icon: <Upload {...iconStyle} />, category: 'Files', execute: () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/json,.json';
      input.onchange = () => {
        const file = input.files?.[0];
        if (!file) return;
        importBrainFromFile(file).then((r) => useGiaStore.getState().addNotification(r.message)).catch(() => useGiaStore.getState().addNotification('Import failed'));
      };
      input.click();
      onClose();
    } },
    { id: 'clear-session', label: 'Clear Current Chat', description: 'Remove all messages from current session', icon: <Eraser {...iconStyle} />, category: 'Chat', execute: () => { const s = useGiaStore.getState(); const sid = s.activeSessionId; if (sid) { s.clearSession(sid); s.addNotification('Session cleared'); } onClose(); } },
    { id: 'mcp-servers', label: 'Manage MCP Servers', description: 'Configure and connect to MCP servers', icon: <Wifi {...iconStyle} />, category: 'System', execute: () => { useGiaStore.getState().setModule('settings'); onClose(); } },
    { id: 'presenter-mode', label: 'Presenter Mode', description: 'Hide GIA for a screen share — restore from the tray', icon: <EyeOff {...iconStyle} />, category: 'System', execute: () => { void togglePresenterMode(); onClose(); } },
    { id: 'toggle-hud', label: 'Toggle Floating HUD', description: 'Show or hide the floating chat window', icon: <MessageSquare {...iconStyle} />, category: 'System', execute: () => { const s = useGiaStore.getState(); const next = !s.showHud; s.setShowHud(next); s.addNotification(`Floating HUD ${next ? 'shown' : 'hidden'}`); onClose(); } },
    { id: 'task-board', label: 'Open Task Board', description: 'View and manage your tasks', icon: <ClipboardList {...iconStyle} />, category: 'Co-Work', execute: () => { void onNavigate?.('task-board'); onClose(); } },
    { id: 'notes-panel', label: 'Open Notes', description: 'View and manage your notes', icon: <StickyNote {...iconStyle} />, category: 'Co-Work', execute: () => { void onNavigate?.('notes-panel'); onClose(); } },
  ];

  const visibleActions = actions.filter(a => {
    // Presenter mode hides an OS window, so it is meaningless in a browser
    // tab — offering it there would be a command that silently does nothing.
    if (a.id === 'presenter-mode' && !presenterSupported()) return false;
    const mod = MODULE_COMMAND_IDS[a.id];
    return !mod || !hiddenModules.includes(mod);
  });

  const filtered = query.trim()
    ? visibleActions.filter(a => {
        const q = query.toLowerCase();
        return a.label.toLowerCase().includes(q) || a.description.toLowerCase().includes(q) || a.category.toLowerCase().includes(q) || a.id.toLowerCase().includes(q);
      })
    : visibleActions;

  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setQuery('');
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    } else {
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx(i => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx(i => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filtered[selectedIdx]) {
        filtered[selectedIdx].execute();
      }
    } else if (e.key === 'Escape') {
      onClose();
    }
  }, [filtered, selectedIdx, onClose]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  // Scroll into view
  useEffect(() => {
    const el = listRef.current?.children[selectedIdx] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx]);

  if (!isOpen) return null;

  const grouped = filtered.reduce((acc, a) => {
    if (!acc[a.category]) acc[a.category] = [];
    acc[a.category].push(a);
    return acc;
  }, {} as Record<string, Action[]>);

  return (
    <div className="fixed inset-0 z-[200] flex items-start justify-center pt-[15vh]" onClick={onClose}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
      <div
        className="relative w-full max-w-xl mx-4 rounded-lg overflow-hidden shadow-2xl"
        style={{ background: 'var(--gia-surface)', border: '1px solid var(--gia-border)' }}
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
      >
        <div className="flex items-center gap-3 px-4 py-3" style={{ borderBottom: '1px solid var(--gia-border)' }}>
          <Search size={16} style={{ color: 'var(--gia-muted)' }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search commands..."
            aria-label="Search commands"
            className="flex-1 bg-transparent text-sm outline-none"
            style={{ color: 'var(--gia-text)' }}
          />
          <kbd className="text-[9px] px-1.5 py-0.5 rounded-sm" style={{ background: 'var(--gia-surface-2)', color: 'var(--gia-muted)' }}>
            ESC
          </kbd>
        </div>

        <div ref={listRef} className="max-h-[50vh] overflow-y-auto p-2 space-y-1">
          {Object.entries(grouped).map(([category, items]) => (
            <div key={category}>
              <p className="text-[9px] font-semibold uppercase tracking-wider px-2 py-1.5" style={{ color: 'var(--gia-muted-2)' }}>
                {category}
              </p>
              {items.map((action) => {
                const globalIdx = filtered.indexOf(action);
                const isSelected = globalIdx === selectedIdx;
                return (
                  <button
                    type="button"
                    key={action.id}
                    onClick={action.execute}
                    onMouseEnter={() => setSelectedIdx(globalIdx)}
                    className="w-full flex items-center gap-3 px-3 py-2 rounded-sm text-left transition-colors"
                    style={{
                      background: isSelected ? 'var(--gia-surface-3)' : 'transparent',
                      color: 'var(--gia-text)',
                    }}
                  >
                    <span className="shrink-0" style={{ color: 'var(--gia-muted)' }}>
                      {action.icon}
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium truncate">{action.label}</p>
                      <p className="text-[10px] truncate" style={{ color: 'var(--gia-muted-2)' }}>
                        {action.description}
                      </p>
                    </div>
                    {isSelected && (
                      <kbd className="text-[9px] px-1.5 py-0.5 rounded-sm shrink-0" style={{ background: 'var(--gia-surface-2)', color: 'var(--gia-muted)' }}>
                        ↵
                      </kbd>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
          {filtered.length === 0 && (
            <p className="text-xs text-center py-6" style={{ color: 'var(--gia-muted-2)' }}>
              No commands found for "{query}"
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

export default CommandPalette;
