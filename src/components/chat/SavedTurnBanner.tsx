import React, { useEffect, useState } from 'react';
import { clearCheckpoint, listCheckpoints, type GenerationCheckpoint } from '../../services/brain/ResilientRelay';

/** A rate limit must not look like the chat was wiped. The turn is on disk. */
export const SavedTurnBanner: React.FC<{ onContinue: (text: string) => void }> = ({ onContinue }) => {
  const [items, setItems] = useState<GenerationCheckpoint[]>(() => listCheckpoints());

  useEffect(() => {
    const refresh = () => setItems(listCheckpoints());
    window.addEventListener('focus', refresh);
    const id = window.setInterval(refresh, 4000);
    return () => {
      window.removeEventListener('focus', refresh);
      window.clearInterval(id);
    };
  }, []);

  if (items.length === 0) return null;
  const latest = items.slice().sort((a, b) => b.savedAt - a.savedAt)[0];
  const kept = latest.accumulatedText.trim().length > 0;

  return (
    <div
      className="mx-3 mt-2 px-3 py-2 rounded-md text-[11px] flex items-center gap-2"
      style={{ background: 'color-mix(in srgb, var(--gia-surface-2) 80%, transparent)', border: '1px solid var(--gia-border)', color: 'var(--gia-text)', backdropFilter: 'blur(12px)' }}
    >
      <span className="flex-1 min-w-0 leading-relaxed">
        {latest.failedProvider} hit a rate limit. This chat is still here{kept ? ', including the partial reply' : ''}. Nothing was deleted.
      </span>
      <button
        type="button"
        onClick={() => {
          onContinue(latest.originalPrompt);
          clearCheckpoint(latest.key);
          setItems(listCheckpoints());
        }}
        className="shrink-0 px-2 py-1 rounded-md"
        style={{ background: 'var(--gia-accent)', color: 'var(--gia-accent-contrast)' }}
      >
        Continue
      </button>
    </div>
  );
};
