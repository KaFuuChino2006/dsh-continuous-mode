/**
 * Completion-verifier verdict parsing and classification.
 *
 * Kept dependency-free so the policy can be unit-tested without the DSH host.
 * Legacy `{done, reason}` conclusions remain supported.
 */

function normalizedWord(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Parse the verifier's final JSON object into one of three outcomes:
 * - pass: task is complete;
 * - advisory: task is deliverable, remaining notes are optional polish;
 * - blocking: an explicit requirement is still missing or unverified.
 */
export function parseConclusion(text) {
    if (typeof text !== 'string' || text === '')
        return undefined;
    try {
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start === -1 || end === -1 || end <= start)
            return undefined;
        const parsed = JSON.parse(text.slice(start, end + 1));
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
            return undefined;
        return classifyConclusion(parsed);
    }
    catch {
        return undefined;
    }
}

/** Classify a parsed JSON verdict while staying backward-compatible with `{done}`. */
export function classifyConclusion(parsed) {
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        return undefined;
    const reason = typeof parsed.reason === 'string' ? parsed.reason.slice(0, 200) : '';
    const verdict = normalizedWord(parsed.verdict);
    const severity = normalizedWord(parsed.severity);

    let kind;
    if (verdict === 'advisory' || severity === 'advisory' || severity === 'minor' || severity === 'suggestion')
        kind = 'advisory';
    else if (verdict === 'blocking' || verdict === 'continue' || severity === 'blocking' || severity === 'blocker')
        kind = 'blocking';
    else if (verdict === 'pass' || verdict === 'done' || verdict === 'complete')
        kind = 'pass';
    else if (parsed.done === true)
        kind = 'pass';
    else if (parsed.done === false)
        kind = 'blocking';
    else
        return undefined;

    return {
        kind,
        done: kind !== 'blocking',
        advisory: kind === 'advisory',
        blocking: kind === 'blocking',
        reason,
    };
}
