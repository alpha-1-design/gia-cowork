import React from 'react';
import { Plus, Settings } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useGiaStore, Module } from '../store/useGiaStore';
import { MODULES } from '../config/appModules';

/**
 * Desktop rail.
 *
 * With the side rooms hidden, a column of one "Chat" icon is a leftover of
 * the catalog. The rail becomes the conversation list: what she is working
 * on, not which app you are inside. Turn rooms back on in Settings and the
 * icon rail returns so those rooms stay one click away.
 */
const AppSidebar: React.FC = () => {
  const {
    currentModule, setModule, createSession, hiddenModules,
    sessions, activeSessionId, setActiveSession,
  } = useGiaStore(useShallow((s) => ({
    currentModule: s.currentModule,
    setModule: s.setModule,
    createSession: s.createSession,
    hiddenModules: s.hiddenModules,
    sessions: s.sessions,
    activeSessionId: s.activeSessionId,
    setActiveSession: s.setActiveSession,
  })));

  const modules = MODULES.filter((m) => m.id !== 'settings' && !hiddenModules.includes(m.id));
  const settings = MODULES.find((m) => m.id === 'settings');
  const conversationRail = modules.length <= 1;

  const startFresh = () => {
    setModule('chat');
    const active = sessions.find((s) => s.id === activeSessionId);
    if (active && active.messages.length === 0) return;
    createSession();
  };

  if (conversationRail) {
    const listed = sessions.filter((s) => {
      const blank = s.messages.length === 0 && (s.title === 'New Chat' || s.title === 'New chat');
      return !blank || s.id === activeSessionId;
    });

    return (
      <aside
        className="hidden md:flex flex-col w-[220px] shrink-0 min-h-0 gia-glass"
        style={{ background: 'color-mix(in srgb, var(--gia-surface) 72%, transparent)', backdropFilter: 'blur(16px) saturate(1.15)', borderRight: '1px solid var(--gia-border)' }}
      >
        <div className="flex items-center justify-between px-3 h-12 shrink-0" style={{ borderBottom: '1px solid var(--gia-border)' }}>
          <span className="gia-display text-[15px] leading-none" style={{ color: 'var(--gia-text)' }}>GIA</span>
          <button
            type="button"
            onClick={startFresh}
            className="w-8 h-8 rounded-md flex items-center justify-center tap-feedback"
            style={{ background: 'var(--gia-surface-2)', border: '1px solid var(--gia-border)', color: 'var(--gia-text)' }}
            title="New chat"
            aria-label="New chat"
          >
            <Plus size={15} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-2 px-2 space-y-0.5">
          {listed.length === 0 && (
            <p className="px-2 py-6 text-[11px] leading-relaxed" style={{ color: 'var(--gia-muted)' }}>
              No tasks yet. Tell her what done looks like.
            </p>
          )}
          {listed.map((sess) => {
            const active = sess.id === activeSessionId && currentModule === 'chat';
            return (
              <button
                key={sess.id}
                type="button"
                onClick={() => { setModule('chat'); setActiveSession(sess.id); }}
                title={sess.title}
                aria-current={active ? 'page' : undefined}
                className="w-full text-left rounded-md px-2.5 py-2 tap-feedback"
                style={{
                  background: active ? 'var(--gia-surface-3)' : 'transparent',
                  color: active ? 'var(--gia-text)' : 'var(--gia-muted)',
                }}
              >
                <span className="block text-[12px] font-medium truncate">{sess.title || 'New chat'}</span>
                <span className="block text-[10px] mt-0.5 truncate" style={{ color: 'var(--gia-muted-2)' }}>
                  {sess.messages.length === 0 ? 'Empty' : `${sess.messages.length} messages`}
                </span>
              </button>
            );
          })}
        </div>

        {settings && (
          <div className="p-2 shrink-0" style={{ borderTop: '1px solid var(--gia-border)' }}>
            <button
              type="button"
              onClick={() => setModule('settings')}
              aria-current={currentModule === 'settings' ? 'page' : undefined}
              className="w-full flex items-center gap-2 rounded-md px-2.5 h-10 text-[12px] tap-feedback"
              style={{
                background: currentModule === 'settings' ? 'var(--gia-surface-3)' : 'transparent',
                color: currentModule === 'settings' ? 'var(--gia-text)' : 'var(--gia-muted)',
              }}
            >
              <Settings size={14} />
              Settings
            </button>
          </div>
        )}
      </aside>
    );
  }

  const Item: React.FC<{ mod: { id: Module; label: string; icon: React.ReactNode; color: string } }> = ({ mod }) => {
    const active = currentModule === mod.id;
    return (
      <button
        onClick={() => setModule(mod.id)}
        title={mod.label}
        aria-label={mod.label}
        aria-current={active ? 'page' : undefined}
        className="relative w-12 h-11 rounded-md flex flex-col items-center justify-center gap-0.5 transition-colors tap-feedback shrink-0"
        style={{
          background: active ? 'var(--gia-surface-3)' : 'transparent',
          color: active ? 'var(--gia-text)' : 'var(--gia-muted-2)',
          border: `1px solid ${active ? 'var(--gia-border-2)' : 'transparent'}`,
        }}
      >
        {active && (
          <span
            className="absolute left-0 top-1/2 -translate-y-1/2 w-[2px] h-5 rounded-sm"
            style={{ background: 'var(--gia-text)' }}
          />
        )}
        <span className="flex items-center justify-center">{mod.icon}</span>
        <span className="text-[8px] font-medium leading-none tracking-wide">{mod.label}</span>
      </button>
    );
  };

  return (
    <aside
      className="hidden md:flex flex-col items-center py-3 gap-1 w-[64px] shrink-0 gia-glass"
      style={{ background: 'color-mix(in srgb, var(--gia-surface) 72%, transparent)', backdropFilter: 'blur(16px) saturate(1.15)', borderRight: '1px solid var(--gia-border)' }}
    >
      <button
        onClick={startFresh}
        className="w-9 h-9 rounded-md flex items-center justify-center transition-colors tap-feedback"
        style={{ background: 'var(--gia-surface-2)', border: '1px solid var(--gia-border)', color: 'var(--gia-text)' }}
        title="New chat"
        aria-label="New chat"
      >
        <Plus size={17} />
      </button>

      <div className="w-8 h-px my-1 shrink-0" style={{ background: 'var(--gia-border)' }} />

      {modules.map((mod) => <Item key={mod.id} mod={mod} />)}

      {settings && (
        <div className="mt-auto pt-2" style={{ borderTop: '1px solid var(--gia-border)' }}>
          <Item mod={settings} />
        </div>
      )}
    </aside>
  );
};

export default AppSidebar;
