import { getContext, saveMetadataDebounced } from "../../../extensions.js";
import {
	METADATA_KEY,
	loadWorldInfo,
	createWorldInfoEntry,
	saveWorldInfo,
	reloadEditor,
	newWorldInfoEntryTemplate,
} from "../../../world-info.js";
import {
	kChronicleMarker,
	kChronicleMarkerVersion,
	kMetadataKey,
	ChronicleLorebookError,
	kChronicleErrorCodes,
	getChronicleMetadata,
	isChronicleEntry,
	findChronicleEntry,
	computeNextSceneNumber,
	decideSceneAction,
} from "./lorebook-meta.js";

export {
	kChronicleMarker,
	kChronicleMarkerVersion,
	kMetadataKey,
	ChronicleLorebookError,
	kChronicleErrorCodes,
	getChronicleMetadata,
	isChronicleEntry,
	findChronicleEntry,
	computeNextSceneNumber,
	decideSceneAction,
};

export function saveChronicleMetadata(scenes, context)
{
	if (!context?.chatMetadata)
		throw new ChronicleLorebookError(kChronicleErrorCodes.INVALID_SCENE_METADATA, "Chat metadata is not available.");

	if (!Array.isArray(scenes))
		throw new ChronicleLorebookError(kChronicleErrorCodes.INVALID_SCENE_METADATA, "scenes must be an array.");

	context.chatMetadata[kMetadataKey] = { scenes };
	saveMetadataDebounced();
}

export async function loadTargetLorebook(context)
{
	const lorebookName = context?.chatMetadata?.[METADATA_KEY];
	if (!lorebookName || typeof lorebookName !== "string")
		throw new ChronicleLorebookError(kChronicleErrorCodes.NO_CHAT_LOREBOOK, "No Chat Lorebook is bound to the current chat. Chronicle needs a Chat Lorebook.");

	let lorebookData;
	try
	{
		lorebookData = await loadWorldInfo(lorebookName);
	}
	catch (e)
	{
		throw new ChronicleLorebookError(kChronicleErrorCodes.LOREBOOK_LOAD_FAILED, `Failed to load Chat Lorebook "${lorebookName}": ${e?.message ?? e}`);
	}

	if (!lorebookData || typeof lorebookData !== "object")
		throw new ChronicleLorebookError(kChronicleErrorCodes.LOREBOOK_LOAD_FAILED, `Chat Lorebook "${lorebookName}" is empty or invalid.`);

	if (!lorebookData.entries || typeof lorebookData.entries !== "object")
		lorebookData.entries = {};

	return { lorebookName, lorebookData };
}

export function createDraftEntry(lorebookName, lorebookData, sourceMetadata)
{
	const entry = createWorldInfoEntry(lorebookName, lorebookData);
	if (!entry)
		throw new ChronicleLorebookError(kChronicleErrorCodes.LOREBOOK_LOAD_FAILED, "Failed to create a Lorebook Entry.");

	const template = newWorldInfoEntryTemplate || {};
	entry.key = Array.isArray(template.key) ? [...template.key] : [];
	entry.keysecondary = Array.isArray(template.keysecondary) ? [...template.keysecondary] : [];
	entry.content = "";
	entry.comment = "";
	entry.constant = true;
	entry.vectorized = false;
	entry.selective = false;
	entry.disable = true;
	entry.position = 0;
	entry.order = 100;
	entry[kChronicleMarker] = {
		version: kChronicleMarkerVersion,
		start: sourceMetadata.start,
		end: sourceMetadata.end,
		fingerprint: sourceMetadata.fingerprint,
		sceneNumber: sourceMetadata.sceneNumber ?? 0,
	};

	return entry;
}

export async function saveDisabledDraft(lorebookName, lorebookData)
{
	await saveWorldInfo(lorebookName, lorebookData, true);
	try
	{
		await Promise.resolve(reloadEditor(lorebookName));
	}
	catch { }
}

export async function commitSceneEntry(context, target, entry, sceneData, sceneNumber)
{
	const { lorebookName, lorebookData } = target;

	entry.comment = sceneData.title;
	entry.content = sceneData.content;
	entry.disable = false;

	await saveWorldInfo(lorebookName, lorebookData, true);
	try
	{
		await Promise.resolve(reloadEditor(lorebookName));
	}
	catch { }

	const sceneRecord = {
		lorebookName,
		entryUid: entry.uid,
		start: sceneData.start,
		end: sceneData.end,
		fingerprint: sceneData.fingerprint,
		sceneNumber,
	};

	const scenes = getChronicleMetadata(context).filter(rec => !(rec.lorebookName === lorebookName && rec.entryUid === entry.uid));
	scenes.push(sceneRecord);
	saveChronicleMetadata(scenes, context);

	return sceneRecord;
}
