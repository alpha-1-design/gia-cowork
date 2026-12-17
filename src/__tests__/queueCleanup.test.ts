import { describe, it, expect, beforeEach } from 'vitest';
import { useGiaStore, hasChildren } from '../store/useGiaStore';
import type { MessageNode } from '../store/useGiaStore';

const user = (id: string): MessageNode => ({
  message: { id, role: 'user', content: `q-${id}`, timestamp: 1 },
  children: [],
});

const assistant = (id: string, children: MessageNode[] = []): MessageNode => ({
  message: { id, role: 'assistant', content: `a-${id}`, timestamp: 1 },
  children,
});

const queued = (id: string, sessionId: string, text: string) => ({
  id,
  sessionId,
  text,
  attachments: [],
  queuedAt: 1,
  holdForVoice: false,
});

describe('message tree helpers', () => {
  it('detects children at any depth', () => {
    const tree: MessageNode[] = [
      user('u1'),
      assistant('a1', [
        assistant('a2', [assistant('a3')]),
      ]),
    ];
    expect(hasChildren(tree, 'a1')).toBe(true);
    expect(hasChildren(tree, 'a2')).toBe(true);
    expect(hasChildren(tree, 'a3')).toBe(false);
    expect(hasChildren(tree, 'u1')).toBe(false);
  });

  it('handles malformed input', () => {
    expect(hasChildren(null as unknown as MessageNode[], 'x')).toBe(false);
    expect(hasChildren([], 'x')).toBe(false);
  });
});

describe('queue scoping', () => {
  beforeEach(() => {
    useGiaStore.setState({ queuedMessages: [] });
  });

  it('clearQueue(session) leaves other chats queued', () => {
    const s = useGiaStore.getState();
    s.enqueueMessage(queued('m1', 's1', 'one'));
    s.enqueueMessage(queued('m2', 's2', 'two'));
    s.clearQueue('s1');
    const left = useGiaStore.getState().queuedMessages.map(m => m.id);
    expect(left).toEqual(['m2']);
  });

  it('clearAllQueues clears every chat', () => {
    const s = useGiaStore.getState();
    s.enqueueMessage(queued('m1', 's1', 'one'));
    s.enqueueMessage(queued('m2', 's2', 'two'));
    s.clearAllQueues();
    expect(useGiaStore.getState().queuedMessages).toEqual([]);
  });

  it('clearAllSessions drops chats, queues and steering notes', () => {
    const s = useGiaStore.getState();
    const one = s.createSession();
    const two = s.createSession();
    s.enqueueMessage(queued('m1', one, 'one'));
    s.addSteering(two, 'steer me');
    s.clearAllSessions();
    const after = useGiaStore.getState();
    expect(after.sessions).toEqual([]);
    expect(after.activeSessionId).toBeNull();
    expect(after.queuedMessages).toEqual([]);
    expect(after.steeringNotes).toEqual([]);
  });
});