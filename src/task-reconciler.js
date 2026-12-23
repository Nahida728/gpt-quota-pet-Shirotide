function activeTaskIdentity(task) {
  if (typeof task?.id === "string" && task.id) return `id:${task.id}`;
  return `fallback:${Number(task?.startedAt) || 0}:${String(task?.projectName || "")}`;
}

// Only live, volatile evidence belongs here. Inferred gaps are never terminal
// evidence on a failed/truncated read, and never extend the last observed clock.
class TaskReconciler {
  constructor() {
    this.activeTaskBaselineEstablished = false;
    this.previousActiveTasks = new Map();
    this.missingTaskCandidates = new Map();
    this.deferredHandoffs = new Map();
  }

  retainUnconfirmed(result, now) {
    const seen = new Set(result.tasks.map(activeTaskIdentity));
    const uncertain = new Map([...this.deferredHandoffs, ...this.previousActiveTasks]);
    const held = [...uncertain].filter(([key]) => !seen.has(key))
      .map(([, { outcome, completedAt, endedAt, ...task }]) => ({ ...task, awaitingEvidence: true }));
    if (held.length) {
      result.tasks = [...result.tasks, ...held].slice(0, 32);
      result.truncated = true;
      if (!result.latestTask || (!result.latestTask.isGoalSummary && result.latestTask.outcome && !seen.size)) {
        result.latestTask = held.at(-1);
      }
      result.observedAt ??= now;
    }
    return result;
  }

  reconcile(result, now) {
    const pendingTasks = [];
    const nestedSteps = [], goalHandoffs = [], continuedTurnIds = [];
    if (result.available) {
      const goals = result.goals || [];
      this.goalStates ??= new Map();
      for (const goal of goals) {
        const old = this.goalStates.get(goal.goalId);
        goal.serviceTier ??= old?.serviceTier || null;
        goal.reasoningEffort ??= old?.reasoningEffort || null;
        goal.projectName ??= old?.projectName || null;
        if (result.latestTask?.isGoalSummary && result.latestTask.goalId === goal.goalId) {
          result.latestTask.telemetry.serviceTier ??= goal.serviceTier;
          result.latestTask.telemetry.reasoningEffort ??= goal.reasoningEffort;
          result.latestTask.projectName ??= goal.projectName;
        }
        if (old?.goalStatus === "active" && goal.goalStatus === "complete" && goal.goalUpdatedAtMs >= old.goalUpdatedAtMs) {
          const endedAt = Math.floor(goal.goalUpdatedAtMs / 1000);
          goalHandoffs.push({ ...goal, id: "goal:" + goal.goalId, isGoalSummary: true, startedAt: Math.floor((goal.goalCreatedAtMs || goal.goalUpdatedAtMs) / 1000),
            endedAt, completedAt: goal.goalUpdatedAtMs, outcome: "completed", elapsedSeconds: goal.goalTimeUsedSeconds,
            estimatedCostUsd: null, telemetry: { serviceTier: goal.serviceTier, reasoningEffort: goal.reasoningEffort }, models: [] });
        }
        this.goalStates.set(goal.goalId, goal);
      }
      const observed = [...result.tasks, ...result.terminalTasks];
      const continued = new Set(observed.map(task => task.continuationOf).filter(Boolean));
      for (const task of observed) {
        if (task.taskKind === "subagent") continue;
        const previousId = task.parentTurnId || task.rootTurnId;
        if (previousId && task.id !== previousId) continued.add(previousId);
        if (task.resumesInterrupted && task.threadId && !task.continuationOf) {
          const previous = [...this.deferredHandoffs.values()].filter(old => old.threadId === task.threadId &&
            old.endedAt <= task.startedAt && old.outcome === "manual-interrupted").sort((a,b) => b.endedAt - a.endedAt)[0];
          if (previous) continued.add(previous.id);
        }
      }
      const nested = task => Boolean(task.goalId || task.parentThreadId || continued.has(task.id));
      continuedTurnIds.push(...continued);
      const currentTasks = new Map(
        result.tasks.map(task => [activeTaskIdentity(task), task])
      );
      const previouslyRunning = new Set(this.previousActiveTasks.keys());
      const terminalTasks = new Map(
        result.terminalTasks.map(task => [activeTaskIdentity(task), task])
      );
      if (this.activeTaskBaselineEstablished) {
        for (const [identity, previous] of this.previousActiveTasks) {
          if (currentTasks.has(identity)) continue;
          const candidate = terminalTasks.get(identity);
          const terminal = !result.truncated || candidate?.explicitTerminal ? candidate : null;
          if (continued.has(previous.id) || (terminal && (nested(previous) || nested(terminal)))) {
            this.missingTaskCandidates.delete(identity);
            this.previousActiveTasks.delete(identity);
            continue;
          }
          if (!terminal && result.truncated) continue;
          // A brief scan/move race is not terminal evidence. Require a second
          // complete read, while freezing the first disappearance's clock.
          if (!terminal && !this.missingTaskCandidates.has(identity)) {
            this.missingTaskCandidates.set(identity, previous);
            continue;
          }
          const frozen = this.missingTaskCandidates.get(identity) || previous;
          if (!terminal && nested(previous)) {
            this.missingTaskCandidates.delete(identity);
            this.previousActiveTasks.delete(identity);
            continue;
          }
          const elapsedSeconds = terminal && terminal.durationKnown !== false
            ? terminal.elapsedSeconds
            : Math.max(0, Math.floor(Number(frozen.elapsedSeconds) || 0));
          const endedAt = terminal?.endedAt ||
            previous.startedAt + elapsedSeconds;
          pendingTasks.push(terminal
            ? {
                ...terminal,
                elapsedSeconds,
                durationKnown: true
              }
            : {
                ...previous,
                endedAt,
                completedAt: endedAt * 1_000,
                elapsedSeconds,
                durationKnown: true,
                outcome: previous.goalStatus ? "managed-stopped" : "abnormal-interrupted"
              });
          this.missingTaskCandidates.delete(identity);
          this.previousActiveTasks.delete(identity);
        }
        // Short turns can start and finish between reads. Require an
        // explicit terminal record newer than the last successful sample.
        const handedOff = new Set(pendingTasks.map(activeTaskIdentity));
        for (const [identity, task] of terminalTasks) {
          if (!nested(task) && task.explicitTerminal && task.completedAt > this.lastTaskObservationAt &&
              task.completedAt <= result.observedAt && !currentTasks.has(identity) && !handedOff.has(identity)) {
            pendingTasks.push(task);
          }
        }
      }
      // A steer can arrive between polls, after the provisional final or abort.
      // Give modern turns a short reconciliation window, retaining genuine stops.
      for (let index = pendingTasks.length - 1; index >= 0; index--) {
        const task = pendingTasks[index];
        if (task.rootTurnId && (task.outcome === "manual-interrupted" || task.explicitTerminal === false) && now - task.completedAt < 12000) {
          this.deferredHandoffs.set(activeTaskIdentity(task), task);
          pendingTasks.splice(index, 1);
        } else this.deferredHandoffs.delete(activeTaskIdentity(task));
      }
      for (const [id, task] of this.deferredHandoffs) {
        if (nested(task) || currentTasks.has(id)) this.deferredHandoffs.delete(id);
        else if ((!result.truncated || task.explicitTerminal) && now - task.completedAt >= 12000) {
          pendingTasks.push(task); this.deferredHandoffs.delete(id);
        }
      }
      // Old log terminals feed historical totals. Only a live branch may
      // pull a pre-baseline parent into the current task center.
      const parentIds = new Set();
      const ancestry = [...result.tasks, ...pendingTasks];
      for (const task of ancestry) {
        for (const parent of [task.parentTurnId, task.rootTurnId]) {
          if (!parent || parent === task.id || parentIds.has(parent)) continue;
          parentIds.add(parent);
          const terminal = terminalTasks.get("id:" + parent);
          if (terminal) ancestry.push(terminal);
        }
      }
      this.recentTreeSteps ??= new Map();
      for (const task of result.tasks) this.recentTreeSteps.delete(activeTaskIdentity(task));
      for (const turnId of continued) this.recentTreeSteps.delete("id:" + turnId);
      for (const task of result.terminalTasks) {
        const id = activeTaskIdentity(task);
        const fresh = this.activeTaskBaselineEstablished && (previouslyRunning.has(id) ||
          (task.completedAt > this.lastTaskObservationAt && task.completedAt <= result.observedAt));
        if (!continued.has(task.id) && !currentTasks.has(id) &&
            (parentIds.has(task.id) || (nested(task) && (fresh || this.recentTreeSteps.has(id))))) this.recentTreeSteps.set(id, task);
      }
      nestedSteps.push(...[...this.recentTreeSteps.values()].sort((a,b) => b.completedAt - a.completedAt).slice(0,96));
      this.recentTreeSteps = new Map(nestedSteps.map(task => [activeTaskIdentity(task),task]));
      for (const identity of currentTasks.keys()) this.missingTaskCandidates.delete(identity);
      this.previousActiveTasks = result.truncated
        ? new Map([...this.previousActiveTasks, ...currentTasks])
        : new Map([...this.missingTaskCandidates, ...currentTasks]);
      this.activeTaskBaselineEstablished = true;
      this.lastTaskObservationAt = Math.max(result.observedAt, this.lastTaskObservationAt || 0);
    }
    this.retainUnconfirmed(result, now);
    return { pendingTasks, goalHandoffs, nestedSteps, continuedTurnIds };
  }
}

module.exports = { TaskReconciler };
