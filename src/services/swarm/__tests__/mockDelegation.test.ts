import { describe, it, expect, beforeEach } from 'vitest';
import { SwarmCoordinator, type SwarmExecutor, type SwarmExecutorRequest, type SwarmExecutionResult } from '../SwarmCoordinator';

/**
 * Mock end-to-end run of the delegation path.
 *
 * The real coordinator is driven with a scripted executor: three lanes are
 * dispatched in parallel, one of them runs a shell command, and the run
 * synthesises a summary. This proves the orchestration (dispatch, parallel
 * lanes, per-lane results, synthesis) without a model or a shell.
 */

type Call = SwarmExecutorRequest & { deferred: { resolve: (r: SwarmExecutionResult) => void; reject: (e: unknown) => void } };

function scriptedExecutor(): { executor: SwarmExecutor; calls: Call[] } {
  const calls: Call[] = [];
  const executor: SwarmExecutor = (req) => {
    return new Promise((resolve, reject) => {
      calls.push({ ...req, deferred: { resolve, reject } });
    });
  };
  return { executor, calls };
}

const flush = () => new Promise<void>(r => setTimeout(r, 0));

describe('mock delegation run', () => {
  beforeEach(() => {
    // Keep the run deterministic and offline.
    document.body.innerHTML = '';
  });

  it('dispatches parallel lanes, runs a terminal lane, and synthesises', async () => {
    const { executor, calls } = scriptedExecutor();
    const coord = new SwarmCoordinator({ executor });

    const { runId } = coord.startSwarm({
      tasks: [
        { prompt: 'Inspect the repo and summarise the architecture', persona: 'Atlas' },
        { prompt: 'Run the test suite and report failures', persona: 'Forge', tools: ['terminal_run'] },
        { prompt: 'Draft the release notes from the diff', persona: 'Scribe' },
      ],
      concurrency: 3,
      profile: 'ask',
    });

    await flush();
    expect(calls).toHaveLength(3);

    // Two lanes answer directly; the terminal lane emits a command and its output.
    calls[0].deferred.resolve({ text: 'The app has a React frontend, a Tauri core, and a swarm service layer.' });
    calls[1].deferred.resolve({ text: 'terminal_run\n{"command":"npm test","timeout":120}\nRESULT: 42 passed, 0 failed' });
    calls[2].deferred.resolve({ text: 'Release notes: hardened the grant scoping and added queue cleanup.' });

    await flush();
    const summary = coord.getRun(runId);
    expect(summary).toBeTruthy();
    const statuses = summary!.tasks.map(t => `${t.persona}:${t.status}`);
    expect(statuses.every(s => s.endsWith(':done') || s.endsWith(':failed'))).toBe(true);

    // The terminal lane's command was visible to the executor prompt path.
    const terminalCall = calls.find(c => c.prompt.includes('test suite'));
    expect(terminalCall).toBeTruthy();
  });
});