// SillyTavern - Inline Chronicle Scenes Extension - Source Fingerprint
//
// Pure SHA-256 fingerprint of a selected range or prepared Scene source.
// Never mutates inputs. Details: architectural-lessons.md.

export const kFingerprintAlgorithm = "SHA-256";
export const kFingerprintPrefix = "sha256:";

// Fields of a SillyTavern message that participate in Scene generation.
const kFingerprintMessageFields = ["role", "name", "mes"];

/**
 * @param {object} msg - SillyTavern message object.
 * @returns {object} Normalized { role, name, mes } record (new object).
 */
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

/**
 * Normalize a range of messages, preserving order.
 * Chronicle flow normally feeds prepared records from scene-source.js
 * through BuildFingerprintPayload instead.
 * @param {Array<object>} messages - Message objects.
 * @returns {Array<object>} Normalized records.
 */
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

/**
 * Stable JSON serialization of normalized records (order preserved).
 * @param {Array<object>} normalizedMessages - Output of NormalizeMessages.
 * @returns {string} Stable JSON string.
 */
export function SerializeNormalizedMessages(normalizedMessages)
{
	if (!Array.isArray(normalizedMessages))
		return "[]";
	return JSON.stringify(normalizedMessages);
}

/**
 * Payload for hashing. Accepts raw messages OR prepared records from
 * scene-source.js ({ role, name, content }); only role/name/mes are read.
 * @param {Array<object>} messages - Message objects or prepared records.
 * @returns {string} Stable JSON string.
 */
export function BuildFingerprintPayload(messages)
{
	if (!Array.isArray(messages))
		return SerializeNormalizedMessages([]);

	// Prepared records from scene-source.js carry { role, name, content }.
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

/**
 * @param {Array<object>} messages - Message objects or prepared records.
 * @returns {Promise<string>} Fingerprint "sha256:<hex>".
 */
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

/**
 * @param {string} stored - Value from chat metadata (e.g. "sha256:...").
 * @param {string} computed - Value from ComputeFingerprint.
 * @returns {boolean} True when both are non-empty and equal.
 */
export function IsFingerprintMatch(stored, computed)
{
	if (!stored || !computed)
		return false;
	return String(stored) === String(computed);
}
