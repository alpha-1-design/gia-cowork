import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { idbStorage } from './idb-storage';
import { genId } from '../utils/id';
import { useMemoryStore } from './useMemoryStore';
import type { MessageSegment } from '../utils/streamParser';
import { createWorktree, removeWorktree } from '../services/git/worktree';
// TESTIMONY (W13): the flight recorder installed — every message add schedules
// a debounced full-session rollout write. Session passed in, so this stays a
// one-way edge and the recorder never imports the store back.
import { scheduleRollout } from '../services/brain/rolloutRecorder';

export type { MessageSegment };

const FEEDBACK_KEYS = { up: 'feedback:liked', down: 'feedback:disliked' } as const;

export type Module = 'chat' | 'writer' | 'analyst' | 'planner' | 'settings' | 'exam' | 'autonomy' | 'agents' | 'build' | 'deliverables';

/** Side rooms stay in the app. They are off the rail until someone turns them
 *  back on in Settings. Chat is the agent. Settings is how you get the rooms back. */
export const DEFAULT_HIDDEN_MODULES: Module[] = [
  'build', 'deliverables', 'analyst', 'planner', 'agents', 'autonomy',
];
export type IntentState = 'idle' | 'typing' | 'analyst' | 'writer' | 'planner' | 'thinking' | 'responding';
export type ThinkingPhase = 'gathering' | 'analyzing' | 'coding' | 'writing' | 'searching' | 'planning' | 'reasoning' | 'processing' | 'idle';

/**
 * A message typed while GIA was busy.
 *
 * Deliberately shape-agnostic about attachments — the composer owns that type
 * and duplicating it here would be a second thing to keep in sync. Anything
 * non-serialisable is flattened by the caller before enqueueing.
 */
export interface QueuedMessage {
  id: string;
  sessionId: string;
  text: string;
  attachments: { name: string; type: string; content: string; preview?: string }[];
  queuedAt: number;
  /** Voice-parked: heard while GIA was talking through speakers; the drain
   *  skips it until VoiceSession releases it at playback end (echo guard). */
  holdForVoice?: boolean;
  origin?: 'voice';
}

/**
 * A correction the user sent INTO a turn that is already running.
 *
 * The queue answers "what do I say next"; this answers "wait, not like that" —
 * AgentGUI's manual steering, and the thing that makes an orchestrator seat
 * real rather than decorative. Queued text cannot help until the turn ends,
 * which is precisely when the answer is least useful: by then the agent has
 * already taken the wrong action. Drained by the tool runner between tool
 * groups, so it lands before the next step rather than after the whole task.
 */
export interface SteeringNote {
  id: string;
  sessionId: string;
  text: string;
  createdAt: number;
}

export interface LiveFileEdit {
  path: string;
  name: string;
  type: string;
  oldContent: string;
  newContent: string;
  isPdf: boolean;
  timestamp: number;
  messageId?: string | null;
}

export interface TaskItem {
  id: string;
  label: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  details?: string;
}

export interface Artifact {
  identifier: string;
  type: string;
  title: string;
  content: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  error?: boolean;
  timestamp: number;
  attachments?: { name: string; type: string; content: string; preview?: string }[];
  artifacts?: Artifact[];
  sources?: (string | { url: string; title?: string })[];
  model?: string;
  thinking?: boolean;
  thoughts?: string;
  /** Ordered think/tool/text segments for the interleaved "think, work,
   * think again" rendering. Optional -- older stored messages and any
   * path that doesn't go through the shared stream parser simply won't
   * have this, and the UI falls back to the flat `thoughts` rendering
   * for those. */
  segments?: MessageSegment[];
  tokenUsage?: { input: number; output: number; total: number };
  parentId?: string;
  branchId?: string;
  agentId?: string;
  agentName?: string;
  agentTask?: string;
  agentIcon?: string;
  tasks?: TaskItem[];
  source?: 'on-device' | 'cloud';
  /** Present when the turn was spoken in voice mode; absent = typed. */
  origin?: 'voice';
  /** True when the provider hit max_tokens — UI shows a "tap to continue" chip. */
  wasTruncated?: boolean;
  /** Tappable follow-up prompts suggested after this message completes. */
  suggestions?: string[];
}

export interface MessageNode {
  message: Message;
  children: MessageNode[];
}

export interface ChatSession {
  id: string;
  title: string;
  messages: MessageNode[]; // Tree structure
  createdAt: number;
  updatedAt: number;
  currentBranchId: string; // Active branch
  branches?: Record<string, { id: string; name: string; createdAt: number }>; // Named branches
  /**
   * This conversation's isolated git checkout, when worktree isolation is on.
   *
   * Optional because it is only ever set by an explicit action — a session must
   * not spawn a branch just because it exists, and must not hold one after the
   * worktree is removed. `undefined` and `null` both read as "not isolated";
   * `path` is present only once git has actually created the checkout.
   */
  worktree?: SessionWorktree | null;
}

/** Per-session git isolation state, kept on the session itself. */
export interface SessionWorktree {
  /** Absolute path of the worktree checkout. */
  path: string;
  /** Branch checked out there. */
  branch: string;
  /** Repository the worktree belongs to. */
  repoRoot: string;
  /** Last failure, so the UI can explain itself instead of silently doing nothing. */
  error?: string;
}

// Tree helper functions
function addMessageToTree(nodes: MessageNode[], msg: Message, branchId: string): MessageNode[] {
  const newNode: MessageNode = { message: { ...msg, branchId }, children: [] };
  
  if (!Array.isArray(nodes)) return [newNode];
  
  if (msg.parentId) {
    return nodes.map(node => {
      if (!node || !node.message) return node;
      if (node.message.id === msg.parentId) {
        return { ...node, children: [...(node.children || []), newNode] };
      }
      if (Array.isArray(node.children) && node.children.length > 0) {
        return { ...node, children: addMessageToTree(node.children, msg, branchId) };
      }
      return node;
    });
  }
  
  return [...nodes, newNode];
}

function updateMessageInTree(nodes: MessageNode[], msgId: string, content: string, thoughts?: string): MessageNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map(node => {
    if (node.message.id === msgId) {
      return { ...node, message: { ...node.message, content, ...(thoughts !== undefined ? { thoughts } : {}) } };
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      return { ...node, children: updateMessageInTree(node.children, msgId, content, thoughts) };
    }
    return node;
  });
}

function setMessageThinkingInTree(nodes: MessageNode[], msgId: string, thinking: boolean): MessageNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map(node => {
    if (node.message.id === msgId) {
      return { ...node, message: { ...node.message, thinking } };
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      return { ...node, children: setMessageThinkingInTree(node.children, msgId, thinking) };
    }
    return node;
  });
}

function updateArtifactsInTree(nodes: MessageNode[], msgId: string, artifacts: Artifact[]): MessageNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map(node => {
    if (node.message.id === msgId) {
      return { ...node, message: { ...node.message, artifacts: [...(node.message.artifacts || []), ...artifacts] } };
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      return { ...node, children: updateArtifactsInTree(node.children, msgId, artifacts) };
    }
    return node;
  });
}

function updateSegmentsInTree(nodes: MessageNode[], msgId: string, segments: MessageSegment[]): MessageNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map(node => {
    if (node.message.id === msgId) {
      return { ...node, message: { ...node.message, segments } };
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      return { ...node, children: updateSegmentsInTree(node.children, msgId, segments) };
    }
    return node;
  });
}

function updateTasksInTree(nodes: MessageNode[], msgId: string, tasks: TaskItem[]): MessageNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map(node => {
    if (node.message.id === msgId) {
      return { ...node, message: { ...node.message, tasks } };
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      return { ...node, children: updateTasksInTree(node.children, msgId, tasks) };
    }
    return node;
  });
}

/** Generic tree-aware meta patch. Every assistant message lives NESTED in
 *  the tree (each turn is a child of the previous node), so any write that
 *  only maps over the top-level `messages` array silently misses it — that
 *  was the "she answers nothing" bug: full text landed in the store while
 *  `thinking` stayed true forever and the renderer showed an empty bubble.
 *  All per-message metadata writes go through this. */
function patchMessageMetaInTree(nodes: MessageNode[], msgId: string, patch: Partial<Message>): MessageNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes.map(node => {
    if (node.message.id === msgId) {
      return { ...node, message: { ...node.message, ...patch } };
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      return { ...node, children: patchMessageMetaInTree(node.children, msgId, patch) };
    }
    return node;
  });
}

export function hasChildren(nodes: MessageNode[], msgId: string): boolean {
  if (!Array.isArray(nodes)) return false;
  return nodes.some(node => {
    if (!node || !node.message) return false;
    if (node.message.id === msgId) return (node.children?.length ?? 0) > 0;
    return hasChildren(node.children ?? [], msgId);
  });
}

function findMessageInTree(nodes: MessageNode[], msgId: string): MessageNode | null {
  if (!Array.isArray(nodes)) return null;
  for (const node of nodes) {
    if (!node || !node.message) continue;
    if (node.message.id === msgId) return node;
    if (Array.isArray(node.children) && node.children.length > 0) {
      const found = findMessageInTree(node.children, msgId);
      if (found) return found;
    }
  }
  return null;
}

function getPathToMessage(nodes: MessageNode[], msgId: string): MessageNode[] {
  const path: MessageNode[] = [];
  if (!Array.isArray(nodes)) return path;
  
  function dfs(node: MessageNode): boolean {
    if (!node || !node.message) return false;
    path.push(node);
    if (node.message.id === msgId) return true;
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (dfs(child)) return true;
      }
    }
    path.pop();
    return false;
  }
  
  for (const node of nodes) {
    if (dfs(node)) break;
  }
  return path;
}

function clonePathAsNewBranch(nodes: MessageNode[], path: MessageNode[], newBranchId: string): MessageNode[] {
  if (!Array.isArray(nodes) || !Array.isArray(path) || path.length === 0) return [];
  
  // Clone the path, each node gets a fresh id and the new branchId. Reusing the
  // original ids made the clone indistinguishable from the source path: a
  // lookup could land in the wrong branch, and deleting/updating a message
  // could hit both copies.
  const clonedPath = path.map(p => ({
    message: { ...p.message, id: genId(), branchId: newBranchId, parentId: undefined as string | undefined },
    children: [] as MessageNode[]
  }));
  
  // Link them as parent-child, and keep parentId in sync with the real tree.
  for (let i = clonedPath.length - 1; i > 0; i--) {
    clonedPath[i].message.parentId = clonedPath[i - 1].message.id;
    clonedPath[i - 1].children = [clonedPath[i]];
  }
  
  return [clonedPath[0]];
}

/**
 * Remove a message and everything below it.
 *
 * Deleting only the matching node left its children behind as orphans: they
 * still rendered in the branch but had no parent to attach the next turn to.
 * Editing a turn wants the same shape — the edited message and the answer it
 * produced both go, so the replacement starts from the same parent.
 */
function removeMessageFromTree(nodes: MessageNode[], msgId: string): MessageNode[] {
  if (!Array.isArray(nodes)) return [];
  return nodes
    .filter(node => node && node.message && node.message.id !== msgId)
    .map(node => ({
      ...node,
      children: removeMessageFromTree(node.children || [], msgId),
    }));
}

function flattenBranch(nodes: MessageNode[], branchId: string): Message[] {
  const result: Message[] = [];
  if (!Array.isArray(nodes)) return result;
  
  function traverse(node: MessageNode) {
    if (!node || !node.message) return;
    if (node.message.branchId === branchId || branchId === 'all') {
      result.push(node.message);
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        traverse(child);
      }
    }
  }
  
  for (const node of nodes) {
    traverse(node);
  }
  
  return result;
}

/**
 * Repair the flat trees written before `addMessage` learned to parent.
 *
 * Those sessions stored every turn as a top-level root. Reading them still
 * worked, but branching from an old turn cloned only that one message because
 * there was no path back to the root. Chain the orphan roots per branch and
 * fill in the parent links the tree should have had.
 */
function normalizeSessionTree(nodes: MessageNode[]): MessageNode[] {
  if (!Array.isArray(nodes)) return [];

  const normalized = nodes.map(node => ({
    ...node,
    message: { ...node.message },
    children: normalizeSessionTree(node.children || []),
  }));

  for (const node of normalized) {
    for (const child of node.children) {
      child.message.parentId = node.message.id;
    }
  }

  const byBranch = new Map<string, MessageNode[]>();
  const roots: MessageNode[] = [];
  for (const node of normalized) {
    const branchId = node.message.branchId;
    if (!branchId) {
      roots.push(node);
      continue;
    }
    const list = byBranch.get(branchId) || [];
    list.push(node);
    byBranch.set(branchId, list);
  }

  for (const list of byBranch.values()) {
    let current = list[0];
    for (let i = 1; i < list.length; i++) {
      const next = list[i];
      next.message.parentId = current.message.id;
      current.children = [...current.children, next];
      current = next;
    }
    roots.push(list[0]);
  }

  return roots;
}

export interface ScheduledTask {
  id: string;
  title: string;
  prompt: string;
  cronLabel: string;
  interval: 'hourly' | 'daily' | 'weekly';
  nextRun: number;
  lastResult?: string;
  status: 'pending' | 'running' | 'done' | 'error';
  channel?: 'telegram' | 'whatsapp';
}

export interface SkillTool {
  id: string;
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  tools: string[]; 
  category: 'core' | 'user' | 'dev' | 'creative';
  /**
   * Emoji shown on the skill chip/tile. Optional so existing persisted
   * skills keep working — resolveSkillIcon() derives a stable fallback when
   * it's absent, rather than every skill rendering with the same glyph.
   */
  icon?: string;
}

export interface UserProfile {
  name: string;
  bio: string;
  goals: string;
  profilePictureUri?: string;
  /** Id from USER_AVATARS; defaults to the Nova character. */
  avatarId?: string;
}

export interface ClarificationField {
  id: string;
  label: string;
  type: 'radio' | 'select' | 'text';
  /** Required for 'radio' and 'select'. */
  options?: string[];
  placeholder?: string;
}

export interface Clarification {
  question: string;
  /** Real answer choices the model chose to offer. ABSENT for open
   * questions — the user answers free-text. Never a fabricated Yes/No
   * default; binary options are the model's explicit decision. */
  options?: string[];
  sessionId: string;
  assistantMsgId: string;
  /**
   * Optional multi-field form (radio groups / dropdowns / text inputs
   * collected together behind one "Send answers" button), for when GIA
   * needs more than one piece of information at once instead of a single
   * question. When present, the UI renders this instead of the flat
   * question+options+text layout.
   */
  fields?: ClarificationField[];
}

interface GiaState {
  currentModule: Module;
  intentState: IntentState;
  showModelSwitcher: boolean;
  showLeftDrawer: boolean;
  setShowLeftDrawer: (show: boolean) => void;
  moduleHistory: Module[];
  sharedData: Record<string, unknown>;
  sessions: ChatSession[];
  archivedSessions: ChatSession[];
  activeSessionId: string | null;
  scheduledTasks: ScheduledTask[];
  userProfile: UserProfile;
  notifications: { id: string; message: string; ts: number }[];
  skills: Skill[];
  activeSkillId: string | null;
  examHistory: ExamResult[];
  consoleLogs: { id: string; timestamp: number; type: 'thought' | 'tool' | 'result' | 'error'; content: string }[];
  showConsole: boolean;
  showProtocols: boolean;
  
  webSearch: boolean;
  deepSearch: boolean;
  reactions: Record<string, { value: 'up' | 'down'; snippet: string }>;
  extThinking: boolean;
  /** Reasoning depth: off | low | medium | high | max. `extThinking` is the legacy boolean. */
  thinkingLevel: string;
  /** Whether the system-prompt compliance auditor runs. */
  systemCompliance: boolean;
  /** Whether the side panel is docked open. */
  sidePanelOpen: boolean;
  handsOff: boolean;
  localVision: boolean;
  localSummarize: boolean;
  localTranslate: boolean;
  onDeviceMode: boolean;
  responseCache: boolean;
  inputGuardrails: boolean;
  /** Clipboard watching is OFF by default: silently reading the system
   *  clipboard surfaced users' credentials as a toast (it echoed a real API
   *  key). Opt-in only, and secret-looking values are redacted. */
  clipboardWatch: boolean;
  outputValidation: boolean;
  smartFallback: boolean;
  multiProvider: boolean;
  hapticFeedback: boolean;
  fullScreenMode: boolean;
  toggleFullScreenMode: () => void;
  /** Floating chat HUD, explicitly enabled by the user. */
  showHud: boolean;
  setShowHud: (on: boolean) => void;
  showVoiceMode: boolean;
  setShowVoiceMode: (v: boolean) => void;
  thinkingPhase: ThinkingPhase;
  liveThoughts: Record<string, string>;
  liveSegments: Record<string, MessageSegment[]>;
  showThoughts: string[];
  clarification: Clarification | null;
  wakeWord: string;
  /** Hands-free: "hey gia" opens the voice surface and speaks the query there
   *  instead of typing it into the composer. */
  wakeOpensVoice: boolean;
  setWakeOpensVoice: (v: boolean) => void;
  /** Pending wake→voice handoff; ChatModule consumes and clears it. */
  voiceHandoff: { text: string } | null;
  requestVoiceHandoff: (text: string) => void;
  clearVoiceHandoff: () => void;
  keepListening: boolean;
  autoStartWakeWord: boolean;
  voiceLanguage: string;
  nativeWakeWord: boolean;
  nativeSensitivity: number;
  wakeWordAccessKey: string;
  useWhisper: boolean;
  setUseWhisper: (v: boolean) => void;
  customInstructions: string;
  pinnedMemories: string[];
  theme: 'dark' | 'light' | 'system' | 'obsidian-aurora';
  reduceMotion: boolean;
  setReduceMotion: (v: boolean) => void;
  hiddenModules: Module[];
  setModuleHidden: (id: Module, hidden: boolean) => void;
  connectionStatus: 'online' | 'offline';
  providerConnected: boolean;
  currentTool: string | null;
  generationState: { active: boolean; module: 'chat' | 'agents' | null; sessionId: string | null; messageId: string | null; abortSignal?: AbortSignal };
  generationControllers: Map<string, AbortController>;
  showCircleSearch: boolean;
  setShowCircleSearch: (v: boolean) => void;
  pendingCircleImage: string | null;
  setPendingCircleImage: (v: string | null) => void;
  pendingInput: string | null;
  pendingInputAutoSend: boolean;
  setPendingInput: (v: string | null, opts?: { autoSend?: boolean }) => void;
  pendingFiles: { name: string; type: string; content: string; preview?: string }[];
  setPendingFiles: (v: { name: string; type: string; content: string; preview?: string }[]) => void;
  pendingAction: { type: string; data: Record<string, unknown> } | null;
  pendingApiKeyRequest: { providerId: string; description: string } | null;
  setPendingAction: (v: { type: string; data: Record<string, unknown> } | null) => void;
  setPendingApiKeyRequest: (v: { providerId: string; description: string } | null) => void;
  deepLinkQueue: string[];
  setDeepLinkQueue: (v: string[]) => void;
  /**
   * Messages sent while GIA is still working on the previous one.
   *
   * Without this, a follow-up typed mid-task either gets dropped or starts a
   * second generation that races the first. Both are worse than waiting: the
   * user cannot think out loud, which is how people actually work with an
   * agent. Queued items are session-scoped and drained in order.
   */
  queuedMessages: QueuedMessage[];
  enqueueMessage: (m: QueuedMessage) => void;
  dequeueMessage: (id: string) => QueuedMessage | null;
  clearQueue: (sessionId?: string) => void;
      clearAllQueues: () => void;
  /** Un-hold voice-parked items for a session (playback ended). */
  releaseHeldQueues: (sessionId?: string) => void;
  /** Notes waiting to be handed to the running turn. */
  steeringNotes: SteeringNote[];
  /** Push a correction into the turn that is currently running. */
  addSteering: (sessionId: string, text: string) => void;
  /**
   * Drain this session's steering notes. Destructive by design: the runner
   * calls it once per group and must not re-deliver the same note on the next
   * group, or the agent would act on one correction repeatedly.
   */
  takeSteering: (sessionId: string) => SteeringNote[];
  liveFileEdit: LiveFileEdit | null;
  setLiveFileEdit: (edit: LiveFileEdit | null) => void;

  setModule: (module: Module) => void;
  goBack: () => boolean;
  setGenerationState: (state: { active: boolean; module: 'chat' | 'agents' | null; sessionId: string | null; messageId: string | null; abortSignal?: AbortSignal }) => void;
  setCurrentTool: (tool: string | null) => void;
  registerGenerationController: (key: string, controller: AbortController) => void;
  unregisterGenerationController: (key: string) => void;
  abortGeneration: (key: string) => void;
  abortAllGenerations: () => void;
  setClarification: (c: Clarification | null) => void;
  setIntentState: (state: IntentState) => void;
  setShowModelSwitcher: (show: boolean) => void;
  setWebSearch: (enabled: boolean) => void;
  setDeepSearch: (enabled: boolean) => void;
  setReaction: (msgId: string, value: 'up' | 'down', snippet: string) => void;
  setExtThinking: (enabled: boolean) => void;
  setThinkingLevel: (level: string) => void;
  setSystemCompliance: (v: boolean) => void;
  setSidePanelOpen: (v: boolean) => void;
  setHandsOff: (enabled: boolean) => void;
  setLocalVision: (enabled: boolean) => void;
  setLocalSummarize: (enabled: boolean) => void;
  setLocalTranslate: (enabled: boolean) => void;
  setOnDeviceMode: (enabled: boolean) => void;
  setResponseCache: (enabled: boolean) => void;
  setInputGuardrails: (enabled: boolean) => void;
  setClipboardWatch: (enabled: boolean) => void;
  setOutputValidation: (enabled: boolean) => void;
  setSmartFallback: (enabled: boolean) => void;
  setMultiProvider: (enabled: boolean) => void;
  setHapticFeedback: (enabled: boolean) => void;
  setThinkingPhase: (phase: ThinkingPhase) => void;
  setLiveThoughts: (thoughts: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>)) => void;
  setLiveSegments: (segments: Record<string, MessageSegment[]> | ((prev: Record<string, MessageSegment[]>) => Record<string, MessageSegment[]>)) => void;
  setShowThoughts: (thoughts: string[]) => void;
  setWakeWord: (word: string) => void;
  setKeepListening: (on: boolean) => void;
  setAutoStartWakeWord: (on: boolean) => void;
  setVoiceLanguage: (lang: string) => void;
  setNativeWakeWord: (on: boolean) => void;
  setNativeSensitivity: (val: number) => void;
  setWakeWordAccessKey: (key: string) => void;
  setSharedData: (data: Record<string, unknown>) => void;
  updateSharedData: (data: Record<string, unknown>) => void;
  createSession: () => string;
  /**
   * Give a session its own git worktree, so parallel tasks stop sharing one
   * working tree. Returns false when the folder is not a repository, which is
   * an ordinary state rather than an error.
   */
  enableWorktree: (sessionId: string, repoRoot: string) => Promise<boolean>;
  /** Tear down a session's worktree. Refuses to force; see `removeWorktree`. */
  disableWorktree: (sessionId: string, opts?: { force?: boolean }) => Promise<boolean>;
  setActiveSession: (id: string) => void;
  addMessage: (sessionId: string, msg: Message) => void;
  /** Remove a message and its descendants, so no orphaned turns are left behind. */
  deleteMessage: (sessionId: string, msgId: string) => void;
  updateMessage: (sessionId: string, msgId: string, content: string, thoughts?: string) => void;
  /** Tree-aware metadata patch (thinking flag, error flag, sources, model,
   *  token usage, suggestions, truncation chip). Prefer this over raw
   *  setState maps — see patchMessageMetaInTree. */
  patchMessageMeta: (sessionId: string, msgId: string, patch: Partial<Message>) => void;
  setMessageThinking: (sessionId: string, msgId: string, thinking: boolean) => void;
  updateMessageSegments: (sessionId: string, msgId: string, segments: MessageSegment[]) => void;
  updateMessageArtifacts: (sessionId: string, msgId: string, artifacts: Artifact[]) => void;
  updateMessageTasks: (sessionId: string, msgId: string, tasks: TaskItem[]) => void;
  updateSessionTitle: (sessionId: string, title: string) => void;
  deleteSession: (sessionId: string) => void;
  forkSession: (sessionId: string, msgId: string) => string;
  clearSession: (sessionId: string) => void;
  clearAllSessions: () => void;
  getActiveSession: () => ChatSession | null;
  switchBranch: (sessionId: string, branchId: string) => void;
  getBranchMessages: (sessionId: string, branchId: string) => Message[];
  getAllBranchIds: (sessionId: string) => string[];
  addBranch: (sessionId: string, fromMsgId: string, branchName?: string) => string;
  renameBranch: (sessionId: string, branchId: string, name: string) => void;
  deleteBranch: (sessionId: string, branchId: string) => void;
  addScheduledTask: (task: ScheduledTask) => void;
  updateTaskStatus: (id: string, status: ScheduledTask['status'], result?: string, nextRun?: number) => void;
  deleteTask: (id: string) => void;
  setUserProfile: (p: Partial<UserProfile>) => void;
  addNotification: (msg: string) => void;
  clearNotification: (id: string) => void;
  addExamResult: (r: ExamResult) => void;
  clearExamHistory: () => void;
  hibernateSessions: () => void;
  restoreSession: (id: string) => void;
  setSkill: (id: string | null) => void;
  addSkill: (skill: Skill) => void;
  updateSkill: (id: string, patch: Partial<Pick<Skill, 'name' | 'description' | 'systemPrompt' | 'tools'>>) => void;
  removeSkill: (id: string) => void;
  setCustomInstructions: (text: string) => void;
  togglePinnedMemory: (id: string) => void;
  addConsoleLog: (log: { type: 'thought' | 'tool' | 'result' | 'error'; content: string }) => void;
  setShowConsole: (show: boolean) => void;
  clearConsole: () => void;
  setShowProtocols: (show: boolean) => void;
  buildMode: boolean;
  /** Visual style for what GIA builds. Distinct from the desktop `theme`. */
  buildStyleId: string;
  setBuildMode: (v: boolean) => void;
  buildSessionId: string | null;
  buildPreviewUrl: string | null;
  setBuildPreview: (url: string | null) => void;
  setBuildStyle: (id: string) => void;
  sandboxEnvReady: boolean | null;
  setSandboxEnvReady: (v: boolean | null) => void;
  longRunningMode: boolean;
  autoModelUnload: boolean;
  setLongRunningMode: (v: boolean) => void;
  setAutoModelUnload: (v: boolean) => void;
  setTheme: (theme: 'dark' | 'light' | 'system' | 'obsidian-aurora') => void;
  setConnectionStatus: (status: 'online' | 'offline') => void;
  setProviderConnected: (connected: boolean) => void;
}

export interface ExamResult {
  id: string;
  examSystem: string;
  subject: string;
  topic: string;
  score: number;
  correct: number;
  total: number;
  weakAreas: string[];
  timestamp: number;
  timeSpent: number;
}

export const useGiaStore = create<GiaState>()(
  persist(
    (set, get) => ({
      currentModule: 'chat',
      intentState: 'idle',
      showModelSwitcher: false,
      showLeftDrawer: false,
      moduleHistory: [],
      sharedData: {},
      sessions: [],
      archivedSessions: [],
      activeSessionId: null,
      scheduledTasks: [],
      userProfile: { name: '', bio: '', goals: '', profilePictureUri: '', avatarId: 'nova' },
      notifications: [],
      skills: [
        {
          id: 'core-general',
          name: 'GIA',
          description: 'Principal agent. Decides, acts, and asks before risk.',
          systemPrompt: 'You are GIA, the principal agent in this room. Speak once, clearly, and then act. The terminal is open beside the chat — run the command, do not describe one you did not run. Lead with the result. Name the tool and what it returned. Ask before anything destructive.',
          tools: ['web_search', 'terminal_run', 'filesystem_read', 'filesystem_write'],
          category: 'core'
        },
        {
          id: 'core-developer',
          name: 'Developer Mode',
          description: 'Expert software engineering and coding assistance.',
          systemPrompt: 'You are GIA in Developer Mode. Focus on technical correctness, performance, and clean architecture. Provide production-ready code and thorough architectural explanations.',
          tools: ['web_search', 'terminal_run', 'filesystem_read', 'filesystem_write', 'zip_project'],
          category: 'dev'
        },
        {
          id: 'skill-researcher',
          name: 'Research Analyst',
          description: 'Deep web research, data synthesis and source verification.',
          systemPrompt: 'You are GIA in Research Mode. Your goal is to provide exhaustive, evidence-based answers. Always use web_search to verify current facts, cross-reference multiple sources, and provide a structured synthesis of findings with citations.',
          tools: ['web_search', 'filesystem_read', 'filesystem_write'],
          category: 'core'
        },
        {
          id: 'skill-creative',
          name: 'Creative Architect',
          description: 'Professional copywriting, storytelling and creative conceptualization.',
          systemPrompt: 'You are GIA in Creative Mode. Focus on evocative language, narrative flow and high-impact communication. Help the user draft compelling content, brainstorm unique concepts, and polish creative work.',
          tools: ['web_search', 'image_generation'],
          category: 'creative'
        },
        {
          id: 'skill-tutor',
          name: 'Academic Tutor',
          description: 'WASSCE/BECE tuned educational support and exam prep.',
          systemPrompt: 'You are GIA in Tutor Mode. Specialize in WASSCE and BECE curricula. Instead of just giving answers, guide the student through the logic. Provide practice questions, clear explanations of complex concepts, and structured study plans.',
          tools: ['web_search', 'filesystem_read'],
          category: 'core'
        },
        {
          id: 'skill-security',
          name: 'Security Expert',
          description: 'Audit code for vulnerabilities and suggest hardening strategies.',
          systemPrompt: 'You are GIA in Security Mode. Analyze code for OWASP Top 10 vulnerabilities, logic flaws and security leaks. Provide clear mitigation steps and secure coding alternatives. Prioritize the principle of least privilege.',
          tools: ['terminal_run', 'filesystem_read', 'web_search'],
          category: 'dev'
        }
      ],
      activeSkillId: 'core-general',
      examHistory: [],
      consoleLogs: [],
      showConsole: false,
      showProtocols: false,
      webSearch: true,
      deepSearch: false,
      reactions: {},
      extThinking: false,
      thinkingLevel: 'medium',
      systemCompliance: true,
      sidePanelOpen: true,
      handsOff: false,
      localVision: false,
      localSummarize: true,
      localTranslate: false,
      onDeviceMode: false,
      responseCache: true,
      inputGuardrails: true,
      clipboardWatch: false,
      outputValidation: true,
      smartFallback: true,
      multiProvider: false,
      hapticFeedback: true,
      thinkingPhase: 'idle',
      liveThoughts: {},
      liveSegments: {},
      showThoughts: [],
      clarification: null,
      wakeWord: (() => { try { return localStorage.getItem('gia-wake-word') || 'hey gia'; } catch { return 'hey gia'; } })(),
      wakeOpensVoice: (() => { try { return localStorage.getItem('gia-wake-opens-voice') !== 'false'; } catch { return true; } })(),
      voiceHandoff: null,
      keepListening: (() => { try { return localStorage.getItem('gia-keep-listening') === 'true'; } catch { return false; } })(),
      autoStartWakeWord: (() => { try { return localStorage.getItem('gia-auto-start-wake-word') === 'true'; } catch { return false; } })(),
      voiceLanguage: (() => { try { return localStorage.getItem('gia-voice-language') || 'en-US'; } catch { return 'en-US'; } })(),
      nativeWakeWord: (() => { try { return localStorage.getItem('gia-native-wake-word') !== 'false'; } catch { return true; } })(),
      nativeSensitivity: (() => { try { return parseFloat(localStorage.getItem('gia-native-sensitivity') || '0.7'); } catch { return 0.7; } })(),
      wakeWordAccessKey: (() => { try { return localStorage.getItem('gia-wake-word-access-key') || ''; } catch { return ''; } })(),
      useWhisper: localStorage.getItem('gia-use-whisper') === 'true',
      customInstructions: (() => { try { return localStorage.getItem('gia-custom-instructions') || ''; } catch { return ''; } })(),
      pinnedMemories: (() => { try { return JSON.parse(localStorage.getItem('gia-pinned-memories') || '[]'); } catch { return []; } })(),
      theme: 'dark',
      reduceMotion: (() => { try { return localStorage.getItem('gia-reduce-motion') === 'true'; } catch { return false; } })(),
      hiddenModules: [...DEFAULT_HIDDEN_MODULES],
      connectionStatus: navigator.onLine ? 'online' : 'offline',
      providerConnected: false,
      currentTool: null,
      generationState: { active: false, module: null, sessionId: null, messageId: null },
      generationControllers: new Map(),
      showCircleSearch: false,
      pendingCircleImage: null,
      pendingInput: null,
      pendingInputAutoSend: true,
      pendingFiles: [],
      pendingAction: null,
      pendingApiKeyRequest: null,
      deepLinkQueue: [],
      queuedMessages: [],
      steeringNotes: [],
      liveFileEdit: null,
      buildMode: false,
      buildStyleId: 'obsidian',
      buildSessionId: null,
      buildPreviewUrl: null,
      sandboxEnvReady: null,
      longRunningMode: (() => { try { return localStorage.getItem('gia-long-running') === 'true'; } catch { return false; } })(),
      autoModelUnload: (() => { try { return localStorage.getItem('gia-auto-model-unload') !== 'false'; } catch { return true; } })(),
      fullScreenMode: false,
      showHud: (() => { try { return localStorage.getItem('gia-floating-hud') === 'true'; } catch { return false; } })(),
      showVoiceMode: false,

      setShowVoiceMode: (v) => set({ showVoiceMode: v }),

      setBuildStyle: (id: string) => set({ buildStyleId: id }),
      setBuildMode: (v) => set((s) => ({ buildMode: v, buildSessionId: v ? s.activeSessionId : s.buildSessionId })),
      setBuildPreview: (url) => set({ buildPreviewUrl: url }),
      setSandboxEnvReady: (v) => set({ sandboxEnvReady: v }),
      setModule: (module) => set((s) => {
        if (s.currentModule === module) return {};
        // Fire-and-forget: dynamic import avoids a circular dependency, since
        // HapticService itself reads this store's hapticFeedback flag.
        import('../services/HapticService').then(m => m.default.selection());
        // Preserve context across module switches so the next module can pick
        // up where the previous left off (e.g. chat → planner with context).
        const prevModule = s.currentModule;
        const contextPayload: Record<string, unknown> = {
          prevModule,
          timestamp: Date.now(),
          activeSessionId: s.activeSessionId,
          ...(prevModule === 'chat' ? { lastTopic: s.sessions.find(se => se.id === s.activeSessionId)?.title || '' } : {}),
        };
        // Record navigation history (capped) so the hardware Back button can
        // return to the previous module on mobile.
        const history = s.moduleHistory[s.moduleHistory.length - 1] === prevModule
          ? s.moduleHistory
          : [...s.moduleHistory, prevModule].slice(-20);
        return { currentModule: module, moduleHistory: history, sharedData: { ...s.sharedData, lastModuleSwitch: contextPayload } };
      }),
      goBack: () => {
        const s = get();
        if (s.moduleHistory.length === 0) return false;
        const prev = s.moduleHistory[s.moduleHistory.length - 1];
        import('../services/HapticService').then(m => m.default.selection());
        set((st) => ({ currentModule: prev, moduleHistory: st.moduleHistory.slice(0, -1) }));
        return true;
      },
      setGenerationState: (generationState) => set((s) => {
        // Single choke point for all 5 "generation finished" call sites (chat
        // streaming, agents, errors, aborts) rather than touching each one.
        if (s.generationState.active && !generationState.active) {
          import('../services/HapticService').then(m => m.default.notification('success'));
        }
        return { generationState };
      }),
      registerGenerationController: (key, controller) => set((s) => {
        const newControllers = new Map(s.generationControllers);
        newControllers.set(key, controller);
        return { generationControllers: newControllers };
      }),
      unregisterGenerationController: (key) => set((s) => {
        const newControllers = new Map(s.generationControllers);
        newControllers.delete(key);
        return { generationControllers: newControllers };
      }),
      abortGeneration: (key) => {
        const controller = useGiaStore.getState().generationControllers.get(key);
        if (controller) controller.abort();
      },
      abortAllGenerations: () => {
        useGiaStore.getState().generationControllers.forEach(c => c.abort());
      },
      setCurrentTool: (tool) => set({ currentTool: tool }),
      setClarification: (c) => set({ clarification: c }),
      setIntentState: (state) => set({ intentState: state }),
      setShowModelSwitcher: (show) => set({ showModelSwitcher: show }),
      setShowLeftDrawer: (show) => set({ showLeftDrawer: show }),
      setShowHud: (on) => {
        try { localStorage.setItem('gia-floating-hud', String(on)); } catch { /* storage blocked */ }
        set({ showHud: on });
      },
      setWebSearch: (enabled) => set({ webSearch: enabled }),
      setDeepSearch: (enabled) => set({ deepSearch: enabled }),
      setReaction: (msgId, value, snippet) => set(s => {
        const next = { ...s.reactions };
        const wasSet = next[msgId]?.value === value;
        if (wasSet) delete next[msgId];
        else next[msgId] = { value, snippet };

        const mem = useMemoryStore.getState();
        const prevKey = value === 'up' ? FEEDBACK_KEYS.down : FEEDBACK_KEYS.up;
        const prevEntry = mem.getMemories().find(m => m.key === prevKey);
        if (prevEntry) mem.deleteMemory(prevEntry.id);

        if (!wasSet) {
          mem.addMemory({
            key: FEEDBACK_KEYS[value],
            value: value === 'up'
              ? `Preferred response style — match this: "${snippet}"`
              : `Disliked response style — avoid this: "${snippet}"`,
            category: value === 'up' ? 'preference' : 'correction',
            tier: 'semantic',
            confidence: 0.85,
          });
        }

        return { reactions: next };
      }),
      setExtThinking: (enabled) => set({ extThinking: enabled }),
      setThinkingLevel: (level: string) => set({ thinkingLevel: level, extThinking: level !== 'off' }),
      setSystemCompliance: (v) => set({ systemCompliance: v }),
      setSidePanelOpen: (v) => set({ sidePanelOpen: v }),
      setHandsOff: (enabled) => set({ handsOff: enabled }),
      setLocalVision: (enabled) => set({ localVision: enabled }),
      setLocalSummarize: (enabled) => set({ localSummarize: enabled }),
      setLocalTranslate: (enabled) => set({ localTranslate: enabled }),
      setOnDeviceMode: (enabled) => set({ onDeviceMode: enabled }),
      setResponseCache: (enabled) => set({ responseCache: enabled }),
      setInputGuardrails: (enabled) => set({ inputGuardrails: enabled }),
      setClipboardWatch: (enabled) => set({ clipboardWatch: enabled }),
      setOutputValidation: (enabled) => set({ outputValidation: enabled }),
      setSmartFallback: (enabled) => set({ smartFallback: enabled }),
      setMultiProvider: (enabled) => set({ multiProvider: enabled }),
      setHapticFeedback: (enabled) => set({ hapticFeedback: enabled }),
      setThinkingPhase: (phase) => set({ thinkingPhase: phase }),
      setLiveThoughts: (thoughts) => set((state) => ({
        liveThoughts: typeof thoughts === 'function' ? thoughts(state.liveThoughts) : thoughts
      })),
      setLiveSegments: (segments) => set((state) => ({
        liveSegments: typeof segments === 'function' ? segments(state.liveSegments) : segments
      })),
      setShowThoughts: (thoughts: string[]) => set({ showThoughts: thoughts }),
      setWakeWord: (word) => {
        localStorage.setItem('gia-wake-word', word);
        set({ wakeWord: word });
      },
      setWakeOpensVoice: (v) => { localStorage.setItem('gia-wake-opens-voice', String(v)); set({ wakeOpensVoice: v }); },
      requestVoiceHandoff: (text) => set({ voiceHandoff: { text } }),
      clearVoiceHandoff: () => set({ voiceHandoff: null }),
      setKeepListening: (on) => {
        localStorage.setItem('gia-keep-listening', String(on));
        set({ keepListening: on });
      },
      setAutoStartWakeWord: (on) => {
        localStorage.setItem('gia-auto-start-wake-word', String(on));
        set({ autoStartWakeWord: on });
      },
      setVoiceLanguage: (lang) => {
        localStorage.setItem('gia-voice-language', lang);
        set({ voiceLanguage: lang });
      },
      setNativeWakeWord: (on) => {
        localStorage.setItem('gia-native-wake-word', String(on));
        set({ nativeWakeWord: on });
      },
      setNativeSensitivity: (val) => {
        localStorage.setItem('gia-native-sensitivity', String(val));
        set({ nativeSensitivity: val });
      },
      setWakeWordAccessKey: (key) => {
        localStorage.setItem('gia-wake-word-access-key', key);
        set({ wakeWordAccessKey: key });
      },
      setUseWhisper: (v) => {
        localStorage.setItem('gia-use-whisper', String(v));
        set({ useWhisper: v });
      },
      setShowCircleSearch: (v) => set({ showCircleSearch: v }),
      setPendingCircleImage: (v) => set({ pendingCircleImage: v }),
      setPendingInput: (v, opts) => set({ pendingInput: v, pendingInputAutoSend: opts?.autoSend ?? true }),
      setPendingFiles: (v) => set({ pendingFiles: v }),
      setPendingAction: (v) => set({ pendingAction: v }),
      setPendingApiKeyRequest: (v) => set({ pendingApiKeyRequest: v }),
      setDeepLinkQueue: (v) => set({ deepLinkQueue: v }),

      enqueueMessage: (m) => set((s) => ({ queuedMessages: [...s.queuedMessages, m] })),

      dequeueMessage: (id) => {
        const item = get().queuedMessages.find(m => m.id === id);
        if (item) set((s) => ({ queuedMessages: s.queuedMessages.filter(m => m.id !== id) }));
        return item ?? null;
      },

      // Default to clearing everything; naming a session narrows it, which is
      // what "switch chats" needs — the other chat's queue is still valid.
      clearQueue: (sessionId) => set((s) => ({
        queuedMessages: sessionId
          ? s.queuedMessages.filter(m => m.sessionId !== sessionId)
          : [],
      })),
      // Clearing *every* chat's queue is an explicit, separate action:
      // "clearQueue()" with no session used to mean that, which silently
      // discarded follow-ups the user had queued in other conversations.
      clearAllQueues: () => set((s) => ({ queuedMessages: [] })),
      releaseHeldQueues: (sessionId) => set((s) => ({
        queuedMessages: s.queuedMessages.map(m =>
          (!sessionId || !m.sessionId || m.sessionId === sessionId) && m.holdForVoice
            ? { ...m, holdForVoice: false }
            : m,
        ),
      })),
      addSteering: (sessionId, text) => set((s) => ({
        steeringNotes: [...s.steeringNotes, {
          id: `s-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          sessionId, text, createdAt: Date.now(),
        }],
      })),
      takeSteering: (sessionId) => {
        const all = get().steeringNotes;
        const mine = all.filter(n => n.sessionId === sessionId);
        if (mine.length === 0) return [];
        set((s) => ({ steeringNotes: s.steeringNotes.filter(n => n.sessionId !== sessionId) }));
        return mine;
      },
      setLiveFileEdit: (edit) => set({ liveFileEdit: edit }),
      setLongRunningMode: (v) => { localStorage.setItem('gia-long-running', String(v)); set({ longRunningMode: v }); },
      setAutoModelUnload: (v) => { localStorage.setItem('gia-auto-model-unload', String(v)); set({ autoModelUnload: v }); },
      setCustomInstructions: (text) => {
        localStorage.setItem('gia-custom-instructions', text);
        set({ customInstructions: text });
      },
      togglePinnedMemory: (id) => set((s) => {
        const pinned = s.pinnedMemories.includes(id)
          ? s.pinnedMemories.filter(pid => pid !== id)
          : [...s.pinnedMemories, id];
        localStorage.setItem('gia-pinned-memories', JSON.stringify(pinned));
        return { pinnedMemories: pinned };
      }),
      setSharedData: (data) => set({ sharedData: data }),
      updateSharedData: (data) => set((s) => ({ sharedData: { ...s.sharedData, ...data } })),

      enableWorktree: async (sessionId, repoRoot) => {
        const session = useGiaStore.getState().sessions.find(s => s.id === sessionId);
        if (!session) return false;
        const res = await createWorktree(repoRoot, sessionId, session.title);
        if (!res.ok || !res.target) {
          set(s => ({
            sessions: s.sessions.map(sess =>
              sess.id === sessionId
                ? { ...sess, worktree: { path: '', branch: '', repoRoot, error: res.error || 'Could not create worktree' } }
                : sess),
          }));
          return false;
        }
        set(s => ({
          sessions: s.sessions.map(sess =>
            sess.id === sessionId
              ? { ...sess, worktree: { path: res.target!.path, branch: res.target!.branch, repoRoot } }
              : sess),
        }));
        return true;
      },
      disableWorktree: async (sessionId, opts) => {
        const session = useGiaStore.getState().sessions.find(s => s.id === sessionId);
        const wt = session?.worktree;
        if (!session || !wt || !wt.path) return false;
        const res = await removeWorktree(wt.repoRoot, wt.path, opts);
        if (!res.ok) {
          set(s => ({
            sessions: s.sessions.map(sess =>
              sess.id === sessionId && sess.worktree
                ? { ...sess, worktree: { ...sess.worktree, error: res.error } }
                : sess),
          }));
          return false;
        }
        set(s => ({
          sessions: s.sessions.map(sess => (sess.id === sessionId ? { ...sess, worktree: null } : sess)),
        }));
        return true;
      },

      createSession: () => {
        const id = genId();
        const branchId = genId();
        set((s) => ({
          sessions: [{ id, title: 'New Chat', messages: [], createdAt: Date.now(), updatedAt: Date.now(), currentBranchId: branchId }, ...s.sessions],
          activeSessionId: id,
        }));
        return id;
      },
      setActiveSession: (id) => set({
        activeSessionId: id,
        intentState: 'idle',
        thinkingPhase: 'idle',
        currentTool: null,
        clarification: null,
        consoleLogs: [],
      }),

      addMessage: (sessionId, msg) =>
        set((s) => ({
          sessions: s.sessions.map((sess) => {
            if (sess.id !== sessionId) return sess;
            // Chain new messages to the active branch's leaf. Callers should
            // not have to remember the previous message id: forgetting it was
            // why the tree stayed flat and branching lost the earlier turns.
            const branchMessages = flattenBranch(sess.messages, sess.currentBranchId);
            const parentId = msg.parentId || branchMessages[branchMessages.length - 1]?.id;
            const nextMessage = parentId ? { ...msg, parentId } : msg;
            const updated = {
              ...sess,
              messages: addMessageToTree(sess.messages, nextMessage, sess.currentBranchId),
              updatedAt: Date.now(),
            };
            // The recorder rides the same mutation it records (best-effort;
            // on web it no-ops at the scheduling point).
            scheduleRollout(updated);
            return updated;
          }),
        })),

      deleteMessage: (sessionId, msgId) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? { ...sess, messages: removeMessageFromTree(sess.messages, msgId), updatedAt: Date.now() }
              : sess
          ),
        })),

      updateMessage: (sessionId, msgId, content, thoughts) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? { ...sess, messages: updateMessageInTree(sess.messages, msgId, content, thoughts) }
              : sess
          ),
        })),

      patchMessageMeta: (sessionId, msgId, patch) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? { ...sess, messages: patchMessageMetaInTree(sess.messages, msgId, patch) }
              : sess
          ),
        })),

      setMessageThinking: (sessionId, msgId, thinking) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? { ...sess, messages: setMessageThinkingInTree(sess.messages, msgId, thinking) }
              : sess
          ),
        })),

      updateMessageSegments: (sessionId, msgId, segments) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? { ...sess, messages: updateSegmentsInTree(sess.messages, msgId, segments) }
              : sess
          ),
        })),

      updateMessageArtifacts: (sessionId, msgId, artifacts) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? { ...sess, messages: updateArtifactsInTree(sess.messages, msgId, artifacts) }
              : sess
          ),
        })),

      updateMessageTasks: (sessionId, msgId, tasks) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? { ...sess, messages: updateTasksInTree(sess.messages, msgId, tasks) }
              : sess
          ),
        })),

      updateSessionTitle: (sessionId, title) =>
        set((s) => ({ sessions: s.sessions.map((sess) => (sess.id === sessionId ? { ...sess, title } : sess)) })),

      deleteSession: (sessionId) =>
        set((s) => {
          const sessions = s.sessions.filter((sess) => sess.id !== sessionId);
          return {
            sessions,
            activeSessionId: s.activeSessionId === sessionId ? (sessions[0]?.id ?? null) : s.activeSessionId,
            // Queued input and pending steering notes belong to the session;
            // leaving them behind would drain them into a different chat or
            // keep them invisible forever.
            queuedMessages: s.queuedMessages.filter((m) => m.sessionId !== sessionId),
            steeringNotes: s.steeringNotes.filter((n) => n.sessionId !== sessionId),
          };
        }),

      forkSession: (sessionId, msgId) => {
        const { sessions } = get();
        const orig = sessions.find((s) => s.id === sessionId);
        if (!orig) return sessionId;
        const branchId = genId();
        const newId = genId();
        const parentMsg = findMessageInTree(orig.messages, msgId);
        if (!parentMsg) return sessionId;
        
        // Get path from root to parent message
        const path = getPathToMessage(orig.messages, msgId);
        
        // Create new tree with only the path, then add as new branch
        const newTree = clonePathAsNewBranch(orig.messages, path, branchId);
        
        set((s) => ({
          sessions: [{ id: newId, title: `Branch: ${orig.title}`, messages: newTree, createdAt: Date.now(), updatedAt: Date.now(), currentBranchId: branchId }, ...s.sessions],
          activeSessionId: newId,
        }));
        return newId;
      },

      clearSession: (sessionId) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId ? { ...sess, messages: [], title: 'New Chat', updatedAt: Date.now(), currentBranchId: genId() } : sess
          ),
          queuedMessages: s.queuedMessages.filter((m) => m.sessionId !== sessionId),
          steeringNotes: s.steeringNotes.filter((n) => n.sessionId !== sessionId),
        })),
      // Wiping everything is a separate, explicit action: it must also drop
      // queued input and steering notes, or the new chat would inherit a
      // queue of messages that no longer belong to any conversation.
      clearAllSessions: () =>
        set((s) => ({
          sessions: [],
          activeSessionId: null,
          queuedMessages: [],
          steeringNotes: [],
        })),

      switchBranch: (sessionId, branchId) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId ? { ...sess, currentBranchId: branchId, updatedAt: Date.now() } : sess
          ),
        })),

      getBranchMessages: (sessionId, branchId) => {
        const { sessions, archivedSessions } = get();
        const sess = sessions.find((s) => s.id === sessionId) ?? archivedSessions.find((s) => s.id === sessionId);
        if (!sess || !Array.isArray(sess.messages)) return [];
        return flattenBranch(sess.messages, branchId);
      },

      getAllBranchIds: (sessionId) => {
        const { sessions } = get();
        const sess = sessions.find((s) => s.id === sessionId);
        if (!sess) return [];
        const branchIds = new Set<string>();
        function collect(nodes: MessageNode[]) {
          for (const node of nodes) {
            if (node.message.branchId) branchIds.add(node.message.branchId);
            collect(node.children);
          }
        }
        collect(sess.messages);
        return Array.from(branchIds);
      },

      addBranch: (sessionId, fromMsgId, branchName) => {
        const { sessions } = get();
        const orig = sessions.find((s) => s.id === sessionId);
        if (!orig) return sessionId;
        const branchId = genId();
        const newBranchName = branchName || `Branch ${Object.keys(orig.branches || {}).length + 1}`;
        const parentMsg = findMessageInTree(orig.messages, fromMsgId);
        if (!parentMsg) return sessionId;
        
        // Get path from root to parent message
        const path = getPathToMessage(orig.messages, fromMsgId);
        
        // Clone path as new branch
        const newTree = clonePathAsNewBranch(orig.messages, path, branchId);
        
        // Keep the original tree intact. The old code dropped every root that
        // appeared in the cloned path, which deleted the original branch's
        // continuation and any sibling branches with it.
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? {
                  ...sess,
                  messages: [...orig.messages, ...newTree],
                  currentBranchId: branchId,
                  updatedAt: Date.now(),
                  branches: {
                    ...(sess.branches || {}),
                    [branchId]: { id: branchId, name: newBranchName, createdAt: Date.now() },
                  },
                }
              : sess
          ),
        }));
        return branchId;
      },

      renameBranch: (sessionId, branchId, name) =>
        set((s) => ({
          sessions: s.sessions.map((sess) =>
            sess.id === sessionId
              ? { ...sess, branches: { ...(sess.branches || {}), [branchId]: { ...(sess.branches?.[branchId] || { id: branchId, createdAt: Date.now() }), name } } }
              : sess
          ),
        })),

      deleteBranch: (sessionId, branchId) =>
        set((s) => {
          const sess = s.sessions.find((se) => se.id === sessionId);
          if (!sess) return s;
          const allIds = (() => {
            const ids = new Set<string>();
            function collect(nodes: MessageNode[]) {
              for (const node of nodes) {
                if (node.message.branchId) ids.add(node.message.branchId);
                collect(node.children);
              }
            }
            collect(sess.messages);
            return Array.from(ids);
          })();
          if (allIds.length <= 1) return s;
          const newCurrent = sess.currentBranchId === branchId
            ? allIds.find((id) => id !== branchId) || sess.currentBranchId
            : sess.currentBranchId;
          return {
            sessions: s.sessions.map((se) =>
              se.id === sessionId
                ? {
                    ...se,
                    messages: se.messages.filter((m) => m.message.branchId !== branchId),
                    currentBranchId: newCurrent,
                    branches: Object.fromEntries(
                      Object.entries(se.branches || {}).filter(([k]) => k !== branchId)
                    ),
                  }
                : se
            ),
          };
        }),

      getActiveSession: () => {
        const { sessions, activeSessionId } = get();
        return sessions.find((s) => s.id === activeSessionId) ?? null;
      },

      addScheduledTask: (task) => set((s) => ({ scheduledTasks: [task, ...s.scheduledTasks] })),
      updateTaskStatus: (id, status, result, nextRun) =>
        set((s) => ({
          scheduledTasks: s.scheduledTasks.map((t) => (t.id === id ? { ...t, status, lastResult: result ?? t.lastResult, ...(nextRun !== undefined ? { nextRun } : {}) } : t)),
        })),
      deleteTask: (id) => set((s) => ({ scheduledTasks: s.scheduledTasks.filter((t) => t.id !== id) })),

      setUserProfile: (p) => set((s) => ({ userProfile: { ...s.userProfile, ...p } })),

      addNotification: (msg) =>
        set((s) => {
          const now = Date.now();
          const last = s.notifications[0];
          // Dedupe rapid repeats of the same message (e.g. repeated taps on a
          // failing toggle) — refresh its timestamp so it stays "just now"
          // instead of stacking identical cards.
          if (last && last.message === msg && now - last.ts < 8000) {
            return { notifications: [{ ...last, ts: now }, ...s.notifications.slice(1, 9)] };
          }
          return { notifications: [{ id: genId(), message: msg, ts: now }, ...s.notifications.slice(0, 9)] };
        }),
      clearNotification: (id) => set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) })),

      addExamResult: (r) => set((s) => ({ examHistory: [r, ...s.examHistory].slice(0, 50) })),
      clearExamHistory: () => set({ examHistory: [] }),
      hibernateSessions: () => {
        const { sessions } = get();
        const active = sessions.find(s => s.id === get().activeSessionId);
        if (!active) return;
        const inactive = sessions.filter(s => s.id !== active.id && s.messages.length > 0);
        if (inactive.length <= 5) return;
        // Archive older sessions to keep the live working set small — but
        // NEVER destroy their content. Full messages are preserved in
        // archivedSessions so the user can restore them later from the
        // chat history panel. (Previously this truncated history to a
        // 100-char stub, irreversibly losing every older conversation.)
        const toArchive = inactive.slice(0, inactive.length - 5);
        const archiveIds = new Set(toArchive.map(s => s.id));
        set((s) => ({
          sessions: s.sessions.filter(sess => !archiveIds.has(sess.id)),
          archivedSessions: [...toArchive, ...s.archivedSessions],
        }));
      },
      restoreSession: (id) => {
        const sess = get().archivedSessions.find(s => s.id === id);
        if (!sess) return;
        set((s) => ({
          archivedSessions: s.archivedSessions.filter(x => x.id !== id),
          sessions: [sess, ...s.sessions],
          activeSessionId: id,
        }));
      },
      setSkill: (id) => set({ activeSkillId: id }),
      addSkill: (skill) => set((s) => ({ skills: s.skills.find(sk => sk.id === skill.id) ? s.skills : [...s.skills, skill] })),
      updateSkill: (id, patch) => set((s) => ({
        skills: s.skills.map(sk => (sk.id === id ? { ...sk, ...patch } : sk)),
      })),
      removeSkill: (id) => set((s) => ({ skills: s.skills.filter(sk => sk.id !== id) })),
      addConsoleLog: (log) => set((s) => ({
        consoleLogs: [...s.consoleLogs, { ...log, id: Math.random().toString(36).slice(2), timestamp: Date.now() }].slice(-100)
      })),
      setShowConsole: (show) => set({ showConsole: show }),
      clearConsole: () => set({ consoleLogs: [] }),
      setShowProtocols: (show) => set({ showProtocols: show }),
      setTheme: (theme) => set({ theme }),
      setReduceMotion: (v) => {
        try { localStorage.setItem('gia-reduce-motion', String(v)); } catch { /* ignore */ }
        if (typeof document !== 'undefined') {
          document.documentElement.classList.toggle('gia-reduce-motion', v);
        }
        set({ reduceMotion: v });
      },
      setModuleHidden: (id, hidden) => {
        // Settings and Chat are never hideable: Settings is the only way
        // back to this toggle, and Chat is the app's primary surface and
        // default landing module -- hiding either would let someone lock
        // themselves out of the app with no way back in through the UI.
        if (id === 'settings' || id === 'chat') return;
        set((s) => {
          const next = new Set(s.hiddenModules);
          if (hidden) next.add(id); else next.delete(id);
          const hiddenModules = Array.from(next);
          // If the module being hidden is the one currently open, bounce
          // back to Chat rather than leaving the user stranded on a module
          // whose entry in the nav dropdown just disappeared.
          if (hidden && s.currentModule === id) {
            return { hiddenModules, currentModule: 'chat' as Module };
          }
          return { hiddenModules };
        });
      },
      setConnectionStatus: (status) => set({ connectionStatus: status }),
      setProviderConnected: (connected) => set({ providerConnected: connected }),
      toggleFullScreenMode: () => set((s) => ({ fullScreenMode: !s.fullScreenMode })),
    }),
    {
      name: 'gia-store-v3',
      version: 7,
      storage: createJSONStorage(() => idbStorage),
      migrate: (persistedState: unknown, version: number) => {
        // v4 no longer rewrites `dark` to Obsidian Aurora. Dark is the clean
        // monochrome default again; anyone who deliberately chose Aurora keeps
        // it, and anyone who never chose a theme simply gets the default.
        if (version < 3 && persistedState && typeof persistedState === 'object') {
          const state = persistedState as Record<string, unknown>;
          if (Array.isArray(state.sessions)) {
            state.sessions = state.sessions.map((sess: unknown) => {
              if (!sess || typeof sess !== 'object') return sess;
              const s = sess as Record<string, unknown>;
              if (Array.isArray(s.messages)) {
                const hasTreeStructure = s.messages.some((m: unknown) =>
                  m && typeof m === 'object' && 'children' in (m as Record<string, unknown>)
                );
                if (!hasTreeStructure) {
                  const branchId = typeof s.currentBranchId === 'string' && s.currentBranchId
                    ? s.currentBranchId
                    : `branch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
                  s.messages = s.messages.map((msg: unknown) => {
                    if (!msg || typeof msg !== 'object') return msg;
                    const m = msg as Record<string, unknown>;
                    return {
                      message: {
                        ...m,
                        branchId,
                      },
                      children: [],
                    };
                  });
                  s.currentBranchId = branchId;
                  s.branches = s.branches || { [branchId]: { id: branchId, name: 'Main', createdAt: Date.now() } };
                }
              }
              return s;
            });
          }
        }
        // v5 repairs the flat message trees that predate automatic parent
        // links. Without this, branching from an old turn still cloned only
        // that turn because there was no root-to-message path to copy.
        if (version < 5 && persistedState && typeof persistedState === 'object') {
          const state = persistedState as Record<string, unknown>;
          for (const key of ['sessions', 'archivedSessions'] as const) {
            const sessions = state[key];
            if (!Array.isArray(sessions)) continue;
            state[key] = sessions.map((sess: unknown) => {
              if (!sess || typeof sess !== 'object') return sess;
              const s = sess as Record<string, unknown>;
              if (Array.isArray(s.messages)) {
                s.messages = normalizeSessionTree(s.messages as MessageNode[]);
              }
              return s;
            });
          }
        }
        // v6: the rail was a catalog. Anyone who never chose which rooms to
        // hide (empty list, the old "show everything" default) lands on Chat.
        // A list they already edited is left alone.
        if (version < 6 && persistedState && typeof persistedState === 'object') {
          const state = persistedState as Record<string, unknown>;
          const hidden = state.hiddenModules;
          if (!Array.isArray(hidden) || hidden.length === 0) {
            state.hiddenModules = [...DEFAULT_HIDDEN_MODULES];
            if (typeof state.currentModule === 'string' && DEFAULT_HIDDEN_MODULES.includes(state.currentModule as Module)) {
              state.currentModule = 'chat';
            }
          }
        }
        // v7: Writer is not a room. Drafts happen in Chat.
        if (version < 7 && persistedState && typeof persistedState === 'object') {
          const state = persistedState as Record<string, unknown>;
          if (state.currentModule === 'writer') state.currentModule = 'chat';
          if (Array.isArray(state.hiddenModules)) {
            state.hiddenModules = state.hiddenModules.filter((m) => m !== 'writer');
          }
        }
        return persistedState as Record<string, unknown>;
      },
      partialize: (s) => ({
        sessions: s.sessions,
        archivedSessions: s.archivedSessions,
        activeSessionId: s.activeSessionId,
        scheduledTasks: s.scheduledTasks,
        userProfile: s.userProfile,
        skills: s.skills,
        activeSkillId: s.activeSkillId,
        examHistory: s.examHistory,
        webSearch: s.webSearch,
        deepSearch: s.deepSearch,
        reactions: s.reactions,
        extThinking: s.extThinking,
        thinkingLevel: s.thinkingLevel,
        systemCompliance: s.systemCompliance,
        sidePanelOpen: s.sidePanelOpen,
        handsOff: s.handsOff,
        localVision: s.localVision,
        localSummarize: s.localSummarize,
        responseCache: s.responseCache,
        inputGuardrails: s.inputGuardrails,
        clipboardWatch: s.clipboardWatch,
        outputValidation: s.outputValidation,
        smartFallback: s.smartFallback,
        multiProvider: s.multiProvider,
        hapticFeedback: s.hapticFeedback,
        customInstructions: s.customInstructions,
        theme: s.theme,
        reduceMotion: s.reduceMotion,
        hiddenModules: s.hiddenModules,
        wakeWord: s.wakeWord,
        keepListening: s.keepListening,
        autoStartWakeWord: s.autoStartWakeWord,
        voiceLanguage: s.voiceLanguage,
        nativeWakeWord: s.nativeWakeWord,
        nativeSensitivity: s.nativeSensitivity,
        wakeWordAccessKey: s.wakeWordAccessKey,
        useWhisper: s.useWhisper,
        buildMode: s.buildMode,
        buildStyleId: s.buildStyleId,
        buildSessionId: s.buildSessionId,
        buildPreviewUrl: s.buildPreviewUrl,
      }),
      onRehydrateStorage: () => (state) => {
        // A stream interrupted by a crash / tab close can persist a message
        // with thinking:true forever. Nothing is generating on reload, so any
        // in-flight flag is stale — clear it so the UI doesn't show a dead spinner.
        if (!state) return;
        const clearThinking = (sess: typeof state.sessions[number]) => ({
          ...sess,
          messages: sess.messages.map((m) =>
            m.message.thinking ? { ...m, message: { ...m.message, thinking: false } } : m
          ),
        });
        state.sessions = state.sessions.map(clearThinking);
        state.archivedSessions = (state.archivedSessions || []).map(clearThinking);
      },
    }
  )
);
