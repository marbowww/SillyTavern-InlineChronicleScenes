export const kFingerprintAlgorithm = "SHA-256";
export const kFingerprintPrefix = "sha256:";

const kFingerprintMessageFields = ["role", "name", "mes"];

export function NormalizeMessage(msg)
{
	const role = (msg?.is_user === true) ? "user" : "assistant";
	const name = (typeof msg?.name === "string") ? msg.name.trim() : "";
	const mes = (typeof msg?.mes === "string") ? msg.mes.trim() : "";

	const record = {};
	for (const field of kFingerprintMessageFields)
	{
		if (field === "role")
			record.role = role;
		else if (field === "name")
			record.name = name;
		else if (field === "mes")
			record.mes = mes;
	}
	return record;
}

export function NormalizeMessages(messages)
{
	if (!Array.isArray(messages))
		return [];

	const normalized = [];
	for (const msg of messages)
	{
		normalized.push(NormalizeMessage(msg));
	}
	return normalized;
}

export function SerializeNormalizedMessages(normalizedMessages)
{
	if (!Array.isArray(normalizedMessages))
		return "[]";
	return JSON.stringify(normalizedMessages);
}

export function BuildFingerprintPayload(messages)
{
	if (!Array.isArray(messages))
		return SerializeNormalizedMessages([]);

	const preparedRecords = messages.every(msg => msg && msg.content !== undefined && msg.role !== undefined);
	if (preparedRecords)
	{
		const normalized = messages.map(msg => ({
			role: msg.role,
			name: msg.name ?? "",
			mes: msg.content,
		}));
		return SerializeNormalizedMessages(normalized);
	}

	return SerializeNormalizedMessages(NormalizeMessages(messages));
}

export async function ComputeFingerprint(messages)
{
	const payload = BuildFingerprintPayload(messages);
	const data = new TextEncoder().encode(payload);
	const digest = await crypto.subtle.digest(kFingerprintAlgorithm, data);
	const hex = Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
	return kFingerprintPrefix + hex;
}

export function IsFingerprintMatch(stored, computed)
{
	if (!stored || !computed)
		return false;
	return String(stored) === String(computed);
}
