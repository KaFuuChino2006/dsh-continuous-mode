/**
 * Auto-tracked tasks belong to one concrete native Goal.
 *
 * A Goal can be paused, completed, cancelled, or replaced without DSH emitting
 * another idle event.  Consequently every consumer of an auto task (steering,
 * verification, restart resume, watchdog, /task continue) must re-check the
 * live Goal immediately before it wakes the agent.  Manual tasks are not bound
 * to Goals and retain their original behaviour.
 */

/**
 * Continuous mode publishes its live instances under this process-wide
 * registry. It is deliberately optional: standalone task-reliability keeps
 * working when the companion is absent or a different version is installed.
 */
export const CONTINUOUS_MODE_OWNERSHIP = Symbol.for('dsh.continuous-mode.ownership.v1');

export function continuousModeOwnsSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '')
        return false;
    const services = globalThis[CONTINUOUS_MODE_OWNERSHIP];
    if (!(services instanceof Set))
        return false;
    for (const service of services) {
        try {
            if (typeof service?.ownsSession === 'function' && service.ownsSession(sessionId) === true)
                return true;
        }
        catch {
            // A torn-down/foreign registry entry must not break standalone use.
        }
    }
    return false;
}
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
    // Continuous mode owns the full work → review → rework lifecycle for this
    // session. A second auto task would duplicate every continuation turn and
    // keep reminding after continuous mode pauses its Goal, so stand down.
    if (continuousModeOwnsSession(task.sessionId ?? agent?.id))
        return { allowed: false, changed: false, goal: undefined, reason: 'continuous-mode' };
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
export function retireAutoTask(task, goal, reason) {
    const status = reason === 'continuous-mode'
        ? 'paused'
        : goal?.phase === 'complete' ? 'done' : 'paused';
    task.status = status;
    task.updatedAt = Date.now();
    task.stopReason = typeof reason === 'string' && reason !== ''
        ? reason
        : goal === undefined || goal === null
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
