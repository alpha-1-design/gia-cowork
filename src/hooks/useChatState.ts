import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useGiaStore } from '../store/useGiaStore';
import { useDraftStore } from '../store/useDraftStore';
import { getMentionableAgents } from '../utils/mentionableAgents';
import { useProviderStore } from '../store/useProviderStore';
import { providerRegistry } from '../services/ProviderRegistry';
import { useProtocolStore } from '../store/useProtocolStore';
import { useShallow } from 'zustand/react/shallow';
import { useVoiceInput } from './useVoiceInput';
import { useFileAttachments } from './useFileAttachments';
import type { Attachment } from './useFileAttachments';
import { useChatGeneration } from './useChatGeneration';
import { useChatMessages } from './useChatMessages';
import { processSlashCommand } from '../services/SlashCommands';
import AnalyticsService from '../services/AnalyticsService';
import { AudioRecorder } from '../services/audioRecorder';
import WhisperService from '../services/WhisperService';
import MCPManager from '../services/MCPManager';

export function useChatState() {
  // Lazy-init from whatever session was active last time this hook mounted, so a
  // draft typed before switching modules (which unmounts ChatModule) survives the
  // round trip. Falls back to '' the very first time there's no session yet.
  const [input, setInputRaw] = useState<string>(() => {
    const sid = useGiaStore.getState().activeSessionId;
    return sid ? useDraftStore.getState().getDraft(sid) : '';
  });
  const currentSessionIdRef = useRef<string | null>(useGiaStore.getState().activeSessionId ?? null);

  // Keep local input state in sync with the persisted draft for whichever
  // session is active, and persist keystrokes as they happen.
  const setInput = useCallback((value: string) => {
    setInputRaw(value);
    useDraftStore.getState().setDraft(currentSessionIdRef.current, value);
  }, []);
  const [showHistory, setShowHistory] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [showSkillPicker, setShowSkillPicker] = useState(false);
  const [expandedMsgs, setExpandedMsgs] = useState<Set<string>>(new Set());
  const [showThoughts, setShowThoughts] = useState<Set<string>>(new Set());
  const [showKnowledge, setShowKnowledge] = useState(false);
  const [clarAnswer, setClarAnswer] = useState('');
  const [showFileManager, setShowFileManager] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [inputContainerHeight, setInputContainerHeight] = useState(140);
  const [showAgentMention, setShowAgentMention] = useState(false);
  const [agentMentionQuery, setAgentMentionQuery] = useState('');

  const fileRef = useRef<HTMLInputElement>(null);
  const imgRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputContainerRef = useRef<HTMLDivElement>(null);
  const audioRecorderRef = useRef(new AudioRecorder());

  const gen = useChatGeneration();
  const genRef = useRef(gen);
  genRef.current = gen;
  const msgOps = useChatMessages();
  const editingMessageIdRef = useRef<string | null>(null);

  const {
    sessions,
    activeSessionId, createSession, setActiveSession,
    addMessage, updateMessage, deleteSession,
    forkSession, clearSession, getActiveSession,
    getBranchMessages, switchBranch, addBranch, renameBranch, deleteBranch, getAllBranchIds,
    userProfile, setIntentState, addNotification,
    setShowConsole, showConsole, consoleLogs,
    webSearch, setWebSearch,
    deepSearch, setDeepSearch,
    extThinking, setExtThinking,
    handsOff, setHandsOff,
    localVision, setLocalVision,
    localTranslate, setLocalTranslate,
    skills, activeSkillId, setSkill,
    wakeWord, thinkingPhase, setThinkingPhase,
    keepListening, currentTool,
    pendingAction,
    clarification, setClarification,
  } = useGiaStore(useShallow(s => ({
    sessions: s.sessions,
    activeSessionId: s.activeSessionId, createSession: s.createSession, setActiveSession: s.setActiveSession,
    addMessage: s.addMessage, updateMessage: s.updateMessage, deleteSession: s.deleteSession,
    forkSession: s.forkSession, clearSession: s.clearSession,
    getActiveSession: s.getActiveSession, getBranchMessages: s.getBranchMessages, switchBranch: s.switchBranch,
    addBranch: s.addBranch, renameBranch: s.renameBranch, deleteBranch: s.deleteBranch, getAllBranchIds: s.getAllBranchIds,
    userProfile: s.userProfile,
    setIntentState: s.setIntentState, addNotification: s.addNotification,
    setShowConsole: s.setShowConsole, showConsole: s.showConsole, consoleLogs: s.consoleLogs,
    webSearch: s.webSearch, setWebSearch: s.setWebSearch,
    deepSearch: s.deepSearch, setDeepSearch: s.setDeepSearch,
    extThinking: s.extThinking, setExtThinking: s.setExtThinking,
    handsOff: s.handsOff, setHandsOff: s.setHandsOff,
    localVision: s.localVision, setLocalVision: s.setLocalVision,
    localTranslate: s.localTranslate, setLocalTranslate: s.setLocalTranslate,
    skills: s.skills, activeSkillId: s.activeSkillId, setSkill: s.setSkill,
    wakeWord: s.wakeWord, thinkingPhase: s.thinkingPhase, setThinkingPhase: s.setThinkingPhase,
    keepListening: s.keepListening, setKeepListening: s.setKeepListening,
    currentTool: s.currentTool,
    clarification: s.clarification, setClarification: s.setClarification,
    pendingAction: s.pendingAction,
  })));

  // When the active session changes (new chat, switched chat, or coming back
  // from another module after a session change elsewhere), swap the composer
  // draft to match: stash whatever was typed for the old session, load
  // whatever was saved for the new one.
  useEffect(() => {
    if (currentSessionIdRef.current === activeSessionId) return;
    currentSessionIdRef.current = activeSessionId ?? null;
    setInputRaw(activeSessionId ? useDraftStore.getState().getDraft(activeSessionId) : '');
    // Reset transient generation/UI state for the new session
    gen.setLoading(false);
    gen.setStreamingMsgId(null);
    gen.setStreamingMsgIds(new Set());
    gen.setLiveThoughts({});
    setExpandedMsgs(new Set());
    setShowThoughts(new Set());
    msgOps.setUndoMsg(null);
    // Tool execution logs are session-scoped — never leak the previous
    // session's tool cards into a fresh chat.
    useProtocolStore.getState().clearConsoleProtocols();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId]);

  const { providers, activeProvider } = useProviderStore(useShallow(s => ({
    providers: s.providers,
    activeProvider: s.activeProvider,
  })));
  const protocols = useProtocolStore(s => s.protocols);
  const activeProtocols = useMemo(() => protocols.filter(p => p.state !== 'confirmed'), [protocols]);
  const providerLabel = providerRegistry.getLabel(activeProvider);
  const providerConnected = providers[activeProvider]?.enabled ?? false;
  const activeModel = providers[activeProvider]?.model ?? '';
  const activeSession = getActiveSession();
  const messages = useMemo(() => {
    if (!activeSession) return [];
    return getBranchMessages(activeSession.id, activeSession.currentBranchId);
  }, [activeSession, getBranchMessages]);

  const {
    attachments, setAttachments, isDragging, dragCounter,
    processingFiles, processingFileName,
    addFiles, handleFile, handlePaste,
    handleDragEnter, handleDragLeave, handleDragOver, handleDrop,
    removeAttachment,
  } = useFileAttachments();
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const setAttachmentsRef = useRef(setAttachments);
  setAttachmentsRef.current = setAttachments;

  const {
    voiceEnabled, setVoiceEnabled, voiceRef, keepListeningRef,
    voiceLanguage,
  } = useVoiceInput(
    gen.abortTimeoutRef,
    useCallback((text: string) => {
      genRef.current.handleSend(text, attachmentsRef.current, setInput, v => setAttachmentsRef.current(v as Attachment[]))
        .catch((e: unknown) => console.error('[chat] voice send failed:', e));
    }, [setInput]),
    setInput,
  );

  const toggleFeature = useCallback((feature: 'webSearch' | 'deepSearch' | 'extThinking' | 'handsOff' | 'listen' | 'vision' | 'translate') => {
    let newFeatureState: boolean | undefined;
    if (feature === 'webSearch') { setWebSearch(!webSearch); newFeatureState = !webSearch; }
    if (feature === 'deepSearch') {
      const next = !deepSearch;
      setDeepSearch(next);
      if (next && !webSearch) setWebSearch(true); // DeepSearch requires web access
      newFeatureState = next;
    }
    if (feature === 'extThinking') { setExtThinking(!extThinking); newFeatureState = !extThinking; }
    if (feature === 'handsOff') { setHandsOff(!handsOff); newFeatureState = !handsOff; }
    if (feature === 'vision') { setLocalVision(!localVision); newFeatureState = !localVision; }
    if (feature === 'translate') { setLocalTranslate(!localTranslate); newFeatureState = !localTranslate; }
    if (feature === 'listen') {
      const newState = !voiceEnabled;
      setVoiceEnabled(newState);
      newFeatureState = newState;

      const useWhisper = useGiaStore.getState().useWhisper;

      if (useWhisper) {
        if (newState) {
          audioRecorderRef.current.start().catch(() => setVoiceEnabled(false));
        } else {
          audioRecorderRef.current.stop().then(async (blob) => {
            if (blob.size < 1000) return;
            if (!WhisperService.isReady) {
              addNotification('Loading Whisper model…');
              await WhisperService.loadModel();
            }
            addNotification('Transcribing…');
            const text = await WhisperService.transcribe(blob);
            if (text) {
              genRef.current.handleSend(text, attachmentsRef.current, setInput, v => setAttachmentsRef.current(v as Attachment[]));
            }
          }).catch(() => {});
        }
      } else {
        if (newState) {
          voiceRef.current.startListening(true);
        } else {
          voiceRef.current.stopListening();
        }
      }
    }
    if (newFeatureState !== undefined) AnalyticsService.trackFeature(feature, newFeatureState);
  }, [setWebSearch, setDeepSearch, setExtThinking, setHandsOff, setLocalVision, setLocalTranslate, setVoiceEnabled, webSearch, deepSearch, extThinking, handsOff, localVision, localTranslate, voiceEnabled, voiceRef, setInput, addNotification]);

  useEffect(() => { if (!activeSessionId) createSession(); }, [activeSessionId, createSession]);

  // Desktop notification + response time tracking
  useEffect(() => {
    if (!gen.loading && gen.responseStartRef.current > 0 && gen.streamingMsgId) {
      const elapsed = Date.now() - gen.responseStartRef.current;
      gen.responseTimesRef.current[gen.streamingMsgId] = elapsed;
      gen.responseStartRef.current = 0;
    }
    if (gen.lastUserMsgRef.current && typeof document !== 'undefined' && document.hidden) {
      const msg = gen.lastUserMsgRef.current;
      gen.lastUserMsgRef.current = '';
      import('../services/DesktopNotifications').then(m =>
        m.default.notifyOnComplete('GIA Response Ready', msg.length > 80 ? msg.slice(0, 80) + '…' : msg)
      );
    }
  }, [gen.loading, gen.streamingMsgId, gen.responseStartRef, gen.responseTimesRef, gen.lastUserMsgRef]);


  // Module switch is handled by store-level generation tracking — request continues
  // so responses don't hang when user navigates away.

  useEffect(() => {
    const el = inputContainerRef.current;
    if (!el) return;
    const updateHeight = () => setInputContainerHeight(el.offsetHeight + 48);
    updateHeight();
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) setInputContainerHeight(entry.contentRect.height + 48);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // External inputs (templates, share target, voice overlay, clipboard monitor,
  // circle-to-search) land in the store and must be consumed even when ChatModule
  // is already mounted — a mount-only effect misses them, which is why tapping a
  // template did nothing. Subscribe so any pending value is always picked up.
  // autoSend:false (templates) drops the text into the composer for editing;
  // autoSend:true (voice/share/overlay) sends it immediately.
  useEffect(() => {
    const consume = () => {
      const store = useGiaStore.getState();

      const circle = store.pendingCircleImage;
      if (circle) {
        const query = store.pendingInput || 'What is in this area?';
        const attachment: Attachment = { name: 'screen-region.png', type: 'image/png', content: '', preview: circle };
        setAttachments(prev => [...prev, attachment]);
        setInput(query);
        store.setPendingCircleImage(null);
        store.setPendingInput(null);
        setTimeout(() => {
          if (query.trim()) {
            genRef.current.handleSend(query, [...attachmentsRef.current, attachment], setInput, v => setAttachmentsRef.current(v as Attachment[]));
          }
        }, 300);
        return;
      }

      const pendingInput = store.pendingInput;
      if (pendingInput) {
        setInput(pendingInput);
        const autoSend = store.pendingInputAutoSend;
        store.setPendingInput(null);
        if (autoSend) {
          setTimeout(() => {
            genRef.current.handleSend(pendingInput, attachmentsRef.current, setInput, v => setAttachmentsRef.current(v as Attachment[]));
          }, 400);
        }
      }

      const pendingFiles = store.pendingFiles;
      if (pendingFiles.length > 0) {
        setAttachments(prev => [...prev, ...pendingFiles.map(f => ({ name: f.name, type: f.type, content: f.content || '', preview: f.preview }))]);
        store.setPendingFiles([]);
      }
    };

    consume(); // handle anything already queued (e.g. share target on first load)
    const unsub = useGiaStore.subscribe((state) => {
      if (state.pendingInput !== null || state.pendingFiles.length > 0 || state.pendingCircleImage) {
        consume();
      }
    });
    return unsub;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pending action: handle deep links, file opens, and other external intents
  useEffect(() => {
    const action = useGiaStore.getState().pendingAction;
    if (!action) return;

    if (action.type === 'deep-link') {
      const url = (action.data?.url as string) || '';
      // Handle MCP OAuth callback
      if (url.startsWith('gia://mcp-oauth-callback')) {
        MCPManager.handleOAuthCallback(url).catch((e) => {
          console.error('[Chat] MCP OAuth callback failed:', e);
          useGiaStore.getState().addNotification('❌ MCP OAuth failed');
        });
        useGiaStore.getState().setPendingAction(null);
      } else {
        setInput(`Handle this link: ${url}`);
        useGiaStore.getState().addNotification(`🔗 Deep link ready to process: ${url.slice(0, 50)}`);
      }
    } else if (action.type === 'file-open') {
      const file = action.data as { name?: string; type?: string; content?: string } | undefined;
      if (file?.name) {
        const attachment: Attachment = { name: file.name, type: file.type || '', content: file.content || '', preview: undefined };
        setAttachments(prev => [...prev, attachment]);
        setInput(`Analyze this file: ${file.name}`);
        useGiaStore.getState().addNotification(`📄 Opened ${file.name}`);
      }
    } else if (action.type === 'shared-image') {
      const uri = action.data?.uri as string;
      const mimeType = (action.data?.mimeType as string) || 'image/png';
      if (uri) {
        const attachment: Attachment = { name: 'shared-image', type: mimeType, content: '', preview: uri };
        setAttachments(prev => [...prev, attachment]);
        setInput('Analyze this image');
        useGiaStore.getState().addNotification('📷 Image received');
      }
    } else if (action.type === 'send-message') {
      const text = (action.data?.text as string) || '';
      if (text) {
        setInput(text);
        useGiaStore.getState().setPendingAction(null);
        setTimeout(() => {
          genRef.current.handleSend(text, [], (v) => setInput(v), (v) => setAttachmentsRef.current(v as Attachment[]))
            .catch((e: unknown) => {
              // A failed turn must not surface as an unhandled rejection that
              // leaves the composer silently busy; the bubble shows the error.
              console.error('[chat] send failed:', e);
            });
        }, 50);
        return;
      }
    } else if (action.type === 'assist' || action.type === 'voice-start') {
      useGiaStore.getState().setModule('chat');
      setTimeout(() => { voiceRef.current?.startListening(true); }, 300);
    }

    useGiaStore.getState().setPendingAction(null);
  }, [setAttachments, pendingAction, voiceRef, setInput]);

  const handleScroll = () => {
    if (!scrollRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    setShowScrollBtn(scrollHeight - scrollTop - clientHeight > 120);
  };

  const scrollToBottom = () => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, gen.loading]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && gen.loading) gen.handleStop();
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key.toLowerCase() === 'l' || e.code.toLowerCase() === 'keyl')) {
        e.preventDefault();
        toggleFeature('listen');
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gen.loading, gen.handleStop, toggleFeature]);

  const handleInputChange = useCallback((value: string) => {
    setInput(value);
    // NOTE: the SkillPicker modal no longer opens on bare "/" — the unified
    // composer menu (services/UnifiedComposer.ts) covers skills inline, and
    // stacking a modal ON TOP of the inline menu was the two-layer mess this
    // replaces. The chip in the composer still opens the picker directly.

    // Detect @-mention for agents
    const atIdx = value.lastIndexOf('@');
    if (atIdx >= 0 && (atIdx === 0 || value[atIdx - 1] === ' ')) {
      const afterAt = value.slice(atIdx + 1);
      // Only show if no space after @ (user is still typing the name)
      if (!afterAt.includes(' ')) {
        setShowAgentMention(true);
        setAgentMentionQuery(afterAt);
        return;
      }
    }
    setShowAgentMention(false);
    setAgentMentionQuery('');
  }, [setInput]);

  const handleAgentMentionSelect = useCallback((agentId: string, agentName: string, task?: string) => {
    const atIdx = input.lastIndexOf('@');
    if (atIdx >= 0) {
      const beforeAt = input.slice(0, atIdx);
      // Task-carrying mention syntax: @Name{specific task}. Keeps each
      // agent's instruction distinct instead of every mentioned agent
      // silently sharing the same free-text blob.
      const mentionText = task ? `@${agentName}{${task}} ` : `@${agentName} `;
      setInput(`${beforeAt}${mentionText}`);
    }
    setShowAgentMention(false);
    setAgentMentionQuery('');
  }, [input, setInput]);

  // Send an arbitrary text immediately (used by follow-up suggestion chips and
  // other programmatic sends) — bypasses the input-bound wrapper above.
  const sendText = useCallback((text: string) => {
    const t = text.trim();
    if (!t) return;
    genRef.current.handleSend(t, [], setInput, v => setAttachmentsRef.current(v as Attachment[]))
      .catch((e: unknown) => console.error('[chat] programmatic send failed:', e));
  }, [setInput]);

  const handleSend = useCallback(() => {
    // ── Slash commands ──────────────────────────────────────
    if (input.trim().startsWith('/')) {
      const result = processSlashCommand(input);
      if (result.handled) {
        if (result.message) {
          const state = useGiaStore.getState();
          const sid = state.activeSessionId || state.createSession();
          state.addMessage(sid, {
            id: Math.random().toString(36).slice(2),
            role: 'assistant',
            content: result.message,
            timestamp: Date.now(),
          });
        }
        if (result.action === 'clear') {
          setInput('');
          return;
        }
        if (result.action === 'show-skills') {
          setShowSkillPicker(true);
          setInput('');
          return;
        }
        setInput('');
        return;
      }
      setShowSkillPicker(true);
      setInput('');
      return;
    }

    const editMsgId = editingMessageIdRef.current;
    if (editMsgId) {
      editingMessageIdRef.current = null;
      const state = useGiaStore.getState();
      const session = state.getActiveSession();
      if (session && state.activeSessionId) {
        // `messages` is a tree, not a flat list. Read the active branch so a
        // nested message is found, then remove the right turn:
        //   - editing a user message removes it and the answer it produced
        //   - editing an assistant message removes its parent user turn and
        //     the assistant turn, then resends that user text
        const msgs = state.getBranchMessages(session.id, session.currentBranchId);
        const msgIndex = msgs.findIndex(m => m.id === editMsgId);
        if (msgIndex >= 0) {
          const target = msgs[msgIndex];
          const removeId = target.role === 'user'
            ? target.id
            : target.parentId || (msgIndex > 0 ? msgs[msgIndex - 1].id : target.id);
          state.deleteMessage(session.id, removeId);
        }
      }
    }

    setShowAgentMention(false);

    // Parse @mentions and resolve agents. Supports two forms:
    //   @Name{specific task}  — explicit, agent-specific instruction
    //   @Name                 — falls back to the shared message text (legacy behavior)
    const agents = getMentionableAgents();
    const mentionedAgents: { id: string; name: string; icon: string; task?: string }[] = [];
    let cleanedInput = input;
    for (const a of agents) {
      const taskPattern = new RegExp(`@${a.name}\\{([^}]*)\\}`);
      const taskMatch = cleanedInput.match(taskPattern);
      if (taskMatch) {
        mentionedAgents.push({ id: a.id, name: a.name, icon: a.icon, task: taskMatch[1].trim() });
        cleanedInput = cleanedInput.replace(taskMatch[0], '').trim();
        continue;
      }
      const plainPattern = `@${a.name}`;
      if (cleanedInput.includes(plainPattern)) {
        mentionedAgents.push({ id: a.id, name: a.name, icon: a.icon });
        cleanedInput = cleanedInput.replace(plainPattern, '').trim();
      }
    }

    // Busy? Queue instead of sending.
    //
    // Sending anyway would start a second generation that races the first and
    // interleaves two answers into one thread; dropping it loses something the
    // user typed. Queueing is what every competing agent does, and it is what
    // lets someone think out loud while the agent is still working.
    const state = useGiaStore.getState();
    if (gen.loading || state.generationState.active) {
      state.enqueueMessage({
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        sessionId: state.activeSessionId ?? '',
        text: input,
        attachments: attachments.map(a => ({ name: a.name, type: a.type, content: a.content, preview: a.preview })),
        queuedAt: Date.now(),
      });
      setInput('');
      setAttachments([]);
      return;
    }

    gen.handleSend(input, attachments, setInput, v => setAttachments(v as Attachment[]), mentionedAgents, cleanedInput || input);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, attachments, gen.handleSend, setAttachments]);

  // Drain the queue as soon as the current turn finishes. Exactly one message
  // per completion, so a queue of three takes three turns rather than firing
  // all three at once and racing each other.
  const queuedCount = useGiaStore(s => s.queuedMessages.length);
  const generationActive = useGiaStore(s => s.generationState.active);
  useEffect(() => {
    if (generationActive || queuedCount === 0) return;
    const state = useGiaStore.getState();
    const next = state.queuedMessages[0];
    // Only drain the chat this hook is driving — a queued message for another
    // session must survive you switching away and coming back.
    if (!next || (activeSessionId && next.sessionId && next.sessionId !== activeSessionId)) return;
    // Voice-parked items stay held until GIA finishes talking (released by
    // VoiceSession) — or until they go stale, so a wedged session can never
    // trap a user's words forever.
    if (next.holdForVoice) {
      if (Date.now() - next.queuedAt > 5 * 60_000) state.releaseHeldQueues(next.sessionId || undefined);
      return;
    }
    state.dequeueMessage(next.id);
    setTimeout(() => {
      // Re-check: the user may have switched chats in the 50 ms between
      // dequeuing and sending. If so, put the message back rather than
      // deliver it into the wrong conversation.
      const now = useGiaStore.getState();
      if (activeSessionId && next.sessionId && next.sessionId !== now.activeSessionId) {
        now.enqueueMessage({ ...next, queuedAt: Date.now() });
        return;
      }
      genRef.current.handleSend(
        next.text,
        next.attachments as Attachment[],
        () => {},
        () => {},
      );
    }, 50);
  }, [generationActive, queuedCount, activeSessionId]);

  const handleEditResend = useCallback((msgId: string) => {
    if (msgOps.handleEditResend(msgId, setInput)) {
      editingMessageIdRef.current = msgId;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgOps.handleEditResend]);

  return {
    input, setInput,
    loading: gen.loading, streamingMsgId: gen.streamingMsgId, streamingMsgIds: gen.streamingMsgIds,
    showAgentMention, setShowAgentMention, agentMentionQuery,
    handleAgentMentionSelect,
    voiceEnabled, setVoiceEnabled, showHistory, setShowHistory,
    historySearch, setHistorySearch, attachments, setAttachments,
    copiedId: msgOps.copiedId,
    showScrollBtn, setShowScrollBtn,
    undoMsg: msgOps.undoMsg, setUndoMsg: msgOps.setUndoMsg,
    showSkillPicker, setShowSkillPicker,
    expandedMsgs, setExpandedMsgs, showThoughts, setShowThoughts,
    liveThoughts: gen.liveThoughts, setLiveThoughts: gen.setLiveThoughts,
    liveSegments: gen.liveSegments, setLiveSegments: gen.setLiveSegments,
    showKnowledge, setShowKnowledge,
    clarAnswer, setClarAnswer, processingFiles, processingFileName, isDragging,
    showFileManager, setShowFileManager, showTools, setShowTools,
    inputContainerHeight, setInputContainerHeight,
    keepListeningRef, voiceRef, dragCounter, undoTimeoutRef: msgOps.undoTimeoutRef,
    abortTimeoutRef: gen.abortTimeoutRef,
    copyTimeoutRef: msgOps.copyTimeoutRef,
    responseStartRef: gen.responseStartRef,
    responseTimesRef: gen.responseTimesRef,
    lastUserMsgRef: gen.lastUserMsgRef, fileRef, imgRef, scrollRef,
    inputContainerRef,
sessions, activeSessionId, createSession, setActiveSession,
    addMessage, updateMessage, deleteSession, forkSession,
    clearSession, getActiveSession, getBranchMessages, switchBranch,
    addBranch, renameBranch, deleteBranch, getAllBranchIds,
    userProfile, setIntentState,
    addNotification, setShowConsole, showConsole, consoleLogs,
    webSearch, setWebSearch, deepSearch, setDeepSearch, extThinking, setExtThinking,
    handsOff, setHandsOff,
    localVision, setLocalVision,
    localTranslate, setLocalTranslate,
    skills, activeSkillId, setSkill,
    wakeWord, thinkingPhase, setThinkingPhase, currentTool,
    clarification, setClarification,
    providers, activeProvider, activeProtocols,
    keepListening, voiceLanguage, activeSession, messages,
    providerLabel, providerConnected, activeModel,
    toggleFeature, handleStop: gen.handleStop,
    handleContinue: gen.handleContinue,
    handleDeleteWithUndo: msgOps.handleDeleteWithUndo,
    handleUndoDelete: msgOps.handleUndoDelete,
    handleInputChange, handleSend, sendText,
    handleClarificationAnswer: gen.handleClarificationAnswer,
    addFiles, handlePaste, handleDragEnter, handleDragLeave,
    handleDragOver, handleDrop, handleFork: msgOps.handleFork,
    handleEditResend, handleRetry: gen.handleRetry, handleRewrite: gen.handleRewrite,
    handleScroll, scrollToBottom, handleFile, removeAttachment,
    copyMessage: msgOps.copyMessage, exportChat: msgOps.exportChat,
    showBranchView: msgOps.showBranchView, setShowBranchView: msgOps.setShowBranchView,
    handleCreateBranch: msgOps.handleCreateBranch,
    liveFileEdit: useGiaStore(s => s.liveFileEdit),
    setLiveFileEdit: useGiaStore(s => s.setLiveFileEdit),
  };
}
