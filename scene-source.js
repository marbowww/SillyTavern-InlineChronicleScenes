export const kGhostMarkerKey = "sc_ghosted";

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

export function IsPreparedGhosted(msg)
{
	return msg?.isGhosted === true;
}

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
