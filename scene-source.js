// SillyTavern - Inline Chronicle Scenes Extension - Scene Source Builder
//
// Pure preparation of the selected range start..end (inclusive):
// includes ghosted messages (extra.sc_ghosted), never mutates chat or
// message objects. Details: architectural-lessons.md.

// Canonical ghost marker used by SillyTavern ghost-extensions.
export const kGhostMarkerKey = "sc_ghosted";

/**
 * @param {number} start - First message index (inclusive).
 * @param {number} end - Last message index (inclusive).
 * @param {number} chatLength - Chat length.
 * @returns {{ ok: true, start: number, end: number } | { ok: false, error: string }}
 */
export function ValidateRange(start, end, chatLength)
{
	if (!Number.isInteger(start) || !Number.isInteger(end))
		return { ok: false, error: "Range start/end must be integers." };

	if (!Number.isInteger(chatLength) || chatLength < 0)
		return { ok: false, error: "Invalid chat length." };

	if (start < 0 || start >= chatLength)
		return { ok: false, error: `Range start ${start} is out of bounds (chat length ${chatLength}).` };

	if (end < start || end >= chatLength)
		return { ok: false, error: `Range end ${end} is out of bounds for start ${start} (chat length ${chatLength}).` };

	return { ok: true, start, end };
}

/**
 * Prepare one message for Scene generation: new plain object, no mutation.
 * Applies the only text transforms (trim) shared by prompt and fingerprint.
 * @param {object} msg - SillyTavern message object from the selected range.
 * @returns {{ content: string, role: "user"|"assistant", name: string, isGhosted: boolean } | null}
 *   Null when the message is not a string message.
 */
export function PrepareMessage(msg)
{
	if (!msg || typeof msg.mes !== "string")
		return null;

	const role = msg.is_user === true ? "user" : "assistant";
	const name = typeof msg.name === "string" ? msg.name.trim() : "";
	const content = msg.mes.trim();

	return {
		content,
		role,
		name,
		isGhosted: msg.extra?.[kGhostMarkerKey] === true,
	};
}

/**
 * Build the prepared Scene source for a range start..end (inclusive).
 * Ghosted messages are included regardless of is_hidden / is_system.
 * @param {Array<object>} chat - Chat array (e.g. stContext.chat).
 * @param {number} start - First message index (inclusive).
 * @param {number} end - Last message index (inclusive).
 * @returns {{ ok: true, messages: Array<object> } | { ok: false, error: string }}
 */
export function BuildSceneSource(chat, start, end)
{
	if (!Array.isArray(chat))
		return { ok: false, error: "Chat is not an array." };

	const range = ValidateRange(start, end, chat.length);
	if (!range.ok)
		return { ok: false, error: range.error };

	const prepared = [];
	for (let i = start; i <= end; ++i)
	{
		const msg = PrepareMessage(chat[i]);
		if (msg !== null)
			prepared.push(msg);
	}

	return { ok: true, messages: prepared };
}

/**
 * Content-only payload for fingerprinting: role, name, trimmed content,
 * in order. Visibility flags, ghost markers and token data are excluded.
 * @param {Array<object>} preparedMessages - Output of BuildSceneSource.
 * @returns {Array<object>} Normalized records.
 */
export function SourceToFingerprintPayload(preparedMessages)
{
	if (!Array.isArray(preparedMessages))
		return [];

	const payload = [];
	for (const msg of preparedMessages)
	{
		payload.push({
			role: msg.role,
			name: msg.name,
			mes: msg.content,
		});
	}
	return payload;
}

/**
 * @param {object} msg - Prepared message (output of PrepareMessage).
 * @returns {boolean} True when the prepared message was ghosted.
 */
export function IsPreparedGhosted(msg)
{
	return msg?.isGhosted === true;
}

/**
 * Legacy path for OriginalMessages outside the range: ordinary prompt-context
 * filtering (is_system, blank text, pre-generate regex). Not used by the
 * Chronicle Scene flow.
 * @returns {Promise<Array<object>>} Prompt-ready message records.
 */
export async function BuildLegacySummarySource(originalMessages, numMsgAfterSummary, stContext, icsInstance, icsSettings, getRegexedString, regexPlacement)
{
	const source = [];
	for (const [index, msg] of originalMessages.entries())
	{
		const localDepth = originalMessages.length - index - 1 + numMsgAfterSummary;
		if (!msg.is_system)
		{
			let msgText = msg.mes.trim();
			if (icsInstance.regexEnabled && icsSettings.regexPreGenerate)
			{
				msgText = getRegexedString(msgText,
					msg.is_user ? regexPlacement.USER_INPUT : regexPlacement.AI_OUTPUT,
					{ isPrompt: true, isEdit: false, depth: localDepth });
			}

			if (msgText.length > 0)
			{
				source.push({ content: msgText, role: msg.is_user ? "user" : "assistant" });
			}
		}
	}
	return source;
}
