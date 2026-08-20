// SillyTavern - Inline Chronicle Scenes Extension - Source Fingerprint
//
// P0 Contract of Source: a pure module.
//
// Responsibilities:
//   * Normalize messages of a selected range into a stable, order-aware payload.
//   * Compute a SHA-256 fingerprint of that payload via the Web Crypto API.
//
// Invariants (must never be violated):
//   1. The same range produces the same fingerprint.
//       Changing text, role, name, or order produces a different fingerprint.
//   2. Computing a fingerprint MUST NOT mutate message objects or stContext.chat.
//      The module never receives stContext and never writes to chatMetadata.
//   3. No asynchronous dependency except Web Crypto (crypto.subtle), which is
//      available in SillyTavern's browser environment.
//
// The fingerprint is not a unique identifier by itself: matching is always
// checked together with range boundaries and Entry ownership (see the
// decision table in plans-and-ideas.txt and architectural-lessons.md).

// =========================
// Constants
// =========================

export const kFingerprintAlgorithm = "SHA-256";
export const kFingerprintPrefix = "sha256:";

// Fields of a SillyTavern message that participate in Scene generation.
// Order matters and is preserved: the sequence itself is part of the source.
const kFingerprintMessageFields = ["role", "name", "mes"];

// =========================
// Pure normalization
// =========================

/**
 * Pick only the generation-relevant fields from a message.
 * Never mutates the source object: returns a new plain object.
 * @param {object} msg - SillyTavern message object.
 * @returns {object} Normalized { role, name, mes } record.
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
 * Normalize a range of messages into a stable array of records.
 * The order of messages is preserved: the sequence is part of the source.
 * @param {Array<object>} messages - Message objects from start..end inclusive.
 * @returns {Array<object>} Array of normalized records (never null).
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

// =========================
// Stable serialization
// =========================

/**
 * Serialize normalized records into a stable JSON string.
 * "Stable" means: same data always produces the same string.
 * The array order is preserved, so a reordered range yields a different string.
 * @param {Array<object>} normalizedMessages - Output of NormalizeMessages.
 * @returns {string} Stable JSON string (never null).
 */
export function SerializeNormalizedMessages(normalizedMessages)
{
	if (!Array.isArray(normalizedMessages))
		return "[]";
	return JSON.stringify(normalizedMessages);
}

// =========================
// Fingerprint
// =========================

/**
 * Compute the fingerprint payload string for a message range.
 * Pure: does not touch stContext or message objects.
 * @param {Array<object>} messages - Message objects from start..end inclusive.
 * @returns {string} Stable JSON string.
 */
export function BuildFingerprintPayload(messages)
{
	return SerializeNormalizedMessages(NormalizeMessages(messages));
}

/**
 * Compute the SHA-256 fingerprint of a message range.
 * Async only because of Web Crypto (crypto.subtle).
 * @param {Array<object>} messages - Message objects from start..end inclusive.
 * @returns {Promise<string>} Fingerprint in the form "sha256:<hex>".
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
 * Compare a stored fingerprint string with a freshly computed one.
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
