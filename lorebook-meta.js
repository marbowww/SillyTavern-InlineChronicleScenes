export const kChronicleMarker = "ics_chronicle";
export const kChronicleMarkerVersion = 1;

export const kMetadataKey = "InlineChronicleScenes";

export class ChronicleLorebookError extends Error
{
	constructor(code, message)
	{
		super(message);
		this.name = "ChronicleLorebookError";
		this.code = code;
	}
}

export const kChronicleErrorCodes = Object.freeze({
	NO_CHAT_LOREBOOK: "NO_CHAT_LOREBOOK",
	LOREBOOK_LOAD_FAILED: "LOREBOOK_LOAD_FAILED",
	ENTRY_NOT_OWNED: "ENTRY_NOT_OWNED",
	INVALID_SCENE_METADATA: "INVALID_SCENE_METADATA",
});

export function getChronicleMetadata(context)
{
	const meta = context?.chatMetadata?.[kMetadataKey];
	if (!meta || !Array.isArray(meta.scenes))
		return [];
	return meta.scenes;
}

export function isChronicleEntry(entry)
{
	return !!entry && entry?.[kChronicleMarker]?.version === kChronicleMarkerVersion;
}

export function findChronicleEntry(lorebookData, entryUid)
{
	const entries = lorebookData?.entries;
	if (!entries || typeof entries !== "object")
		return null;

	if (entryUid !== null && entryUid !== undefined)
	{
		const entry = entries[entryUid];
		if (entry && isChronicleEntry(entry))
			return entry;
		return null;
	}

	return null;
}

export function computeNextSceneNumber(lorebookData)
{
	const entries = lorebookData?.entries;
	if (!entries || typeof entries !== "object")
		return 1;

	let max = 0;
	for (const entry of Object.values(entries))
	{
		if (!isChronicleEntry(entry))
			continue;
		const n = Number(entry?.[kChronicleMarker]?.sceneNumber);
		if (Number.isFinite(n) && n > max)
			max = n;
	}
	return max + 1;
}

export function decideSceneAction({ lorebookData, existingRecord, confirmOverwrite })
{
	if (existingRecord)
	{
		const entry = findChronicleEntry(lorebookData, existingRecord.entryUid);
		if (!entry)
		{
			const rawEntry = lorebookData?.entries?.[existingRecord.entryUid];
			if (rawEntry)
			{
				return {
					action: "error",
					code: kChronicleErrorCodes.ENTRY_NOT_OWNED,
					message: "The target Entry is not owned by Chronicle and will not be modified.",
				};
			}
			return { action: "create" };
		}

		if (!confirmOverwrite)
			return { action: "await_confirmation" };

		return { action: "overwrite", entry };
	}

	return { action: "create" };
}
