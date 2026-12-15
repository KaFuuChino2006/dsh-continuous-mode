/**
 * Auto-tracked tasks belong to one concrete native Goal.
 *
 * A Goal can be paused, completed, cancelled, or replaced without DSH emitting
 * another idle event.  Consequently every consumer of an auto task (steering,
 * verification, restart resume, watchdog, /task continue) must re-check the
 * live Goal immediately before it wakes the agent.  Manual tasks are not bound
 * to Goals and retain their original behaviour.
 */
export function goalView(ctx, agent) {
    try {
        const goals = ctx.get('goals');
        const view = goals?.get?.(agent);
        if (view !== undefined && view !== null && typeof view === 'object')
            return view;
    }
    catch {
        // Goal service unavailable: auto tasks fail closed.
    }
    return undefined;
}

/** Legacy auto tasks did not persist goalId: creation time scopes them to one Goal. */
export function autoTaskBelongsToGoal(task, goal) {
    if (typeof task.goalId === 'string' && task.goalId !== '')
        return task.goalId === goal.id;
    return typeof goal.createdAt === 'number' && typeof task.createdAt === 'number'
        && task.createdAt >= goal.createdAt;
}

/**
 * Reconcile a task just before an automatic action.
 * Returns { allowed, changed, goal }.  For legacy active tasks with no goalId,
 * a matching live armed Goal is bound once and the caller persists `changed`.
 */
export function reconcileAutoTaskGoal(ctx, agent, task) {
    if (task === undefined || task === null || task.source !== 'auto')
        return { allowed: task !== undefined && task !== null, changed: false, goal: undefined };
    const goal = goalView(ctx, agent);
    const running = goal !== undefined && goal !== null
        && goal.phase === 'active' && goal.activation === 'armed';
    if (!running)
        return { allowed: false, changed: false, goal };
    if (typeof task.goalId === 'string' && task.goalId !== '')
        return { allowed: task.goalId === goal.id, changed: false, goal };
    // Never resurrect an old unbound task for a newer Goal.
    if (!autoTaskBelongsToGoal(task, goal))
        return { allowed: false, changed: false, goal };
    task.goalId = goal.id;
    return { allowed: true, changed: true, goal };
}

/** Terminalise a stale auto task; done Goals produce a done credential, others pause. */
export function retireAutoTask(task, goal) {
    const status = goal?.phase === 'complete' ? 'done' : 'paused';
    task.status = status;
    task.updatedAt = Date.now();
    task.stopReason = goal === undefined || goal === null
        ? 'goal-missing'
        : goal.phase !== 'active'
            ? `goal-${String(goal.phase)}`
            : goal.activation !== 'armed'
                ? 'goal-disarmed'
                : task.goalId === undefined
                    ? 'goal-unbound'
                    : 'goal-replaced';
    return status;
}
