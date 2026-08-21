const kMsgBtnColours = {
	default: null,
	selected: "#4CAF50",
	between: "#FFEB3B",
	clearable: "#2196F3",
};

const kDepthColours = [
	"#FF9AA2",
	"#FFB347",
	"#FFF275",
	"#B5E550",
	"#8EE5D8",
	"#89CFF0",
	"#A28CFF",
	"#FFB7CE",
	"#C7FF8F",
];

import { getGeneratingApi, getGeneratingModel, this_chid, system_avatar, default_avatar } from "../../../../script.js";
import { timestampToMoment } from '../../../../scripts/utils.js';
import { getMessageTimeStamp } from '../../../../scripts/RossAscends-mods.js';
import { power_user } from '../../../../scripts/power-user.js';
import { getRegexedString, regex_placement } from "../../../extensions/regex/engine.js";

import
{
	kSettingsFile,
	kExtraDataKey,
	kOriginalMessagesKey,
	kMessageEstimatedTokenCountKey,
	ShowError,
	ShowWarning,
	Sleep,
	SafeJsonStringify,
	GetICSInstance,
	IsOperationLockEngaged,
	GetMessageByIndex
} from './common.js';

import
{
	gSettings,
	LoadSettings,
	UpdateSettingsUI,
	SetupOnSettingChangeEvents
} from './settings.js'

import
{
	MakeSummaryPrompt,
	StartGenerate,
	FinishGenerate,
	BuildSceneSource,
	BuildLegacySummarySource,
} from './generate.js'

import
{
	loadTargetLorebook,
	createDraftEntry,
	commitSceneEntry,
	saveDisabledDraft,
	getChronicleMetadata,
	decideSceneAction,
	ChronicleLorebookError,
	kChronicleErrorCodes,
} from './lorebook.js'

import { ComputeFingerprint } from './fingerprint.js'

console.log("[ICS] Module loaded");

function GetDepthColour(depth)
{
	return kDepthColours[depth % kDepthColours.length];
}

function GetDepthColourWithAlpha(depth, alpha)
{
	const alphaHex = Math.round(alpha * 255).toString(16).padStart(2, "0").toUpperCase();
	return GetDepthColour(depth) + alphaHex;
}

function MakeSpinner()
{
	const spinner = document.createElement("div");
	spinner.className = "ics_loading_spinner";
	spinner.innerHTML = '<i class="fa-solid fa-spinner"></i>';

	return spinner;
}

async function SaveAndReloadChat(stContext, errorMsg = null)
{
	try
	{
		await stContext.saveChat();
		await stContext.reloadCurrentChat();
	}
	catch (e)
	{
		if (errorMsg)
			ShowError(errorMsg);

		return false;
	}

	return true;
}

function GetSelection(stContext)
{
	if (!stContext.chatMetadata.ics_selection)
		stContext.chatMetadata.ics_selection = { start: null, end: null };
	return stContext.chatMetadata.ics_selection;
}

function ClearSelection(stContext, refresh = true)
{
	stContext.chatMetadata.ics_selection = { start: null, end: null };
	if (refresh)
		RefreshAllMessageButtons();
}

function IsMsgInRange(msgIndex, selection)
{
	return selection.start !== null
		&& selection.end !== null
		&& msgIndex >= selection.start
		&& msgIndex <= selection.end;
}

function IsValidRangeSelection(selection)
{
	return selection.start !== null
		&& selection.end !== null
		&& (selection.end - selection.start) >= 1;
}

function HasLegacyOriginalMessages(msgObject)
{
	return msgObject && msgObject.extra && msgObject.extra[kExtraDataKey] && Array.isArray(msgObject.extra[kExtraDataKey][kOriginalMessagesKey]);
}

function RecoverOldData(msgObject)
{
	if (HasLegacyOriginalMessages(msgObject))
	{
		msgObject[kExtraDataKey] = msgObject.extra[kExtraDataKey];
		delete msgObject.extra[kExtraDataKey];

		for (const swipe of msgObject.swipe_info)
		{
			delete swipe.extra[kExtraDataKey];
		}

		const originalMessges = msgObject[kExtraDataKey][kOriginalMessagesKey] ?? null;
		if (originalMessges)
		{
			for (let msg of originalMessges)
			{
				RecoverOldData(msg);
			}
		}

		return true;
	}

	return false;
}

function HasOriginalMessages(msgObject)
{
	return msgObject && msgObject[kExtraDataKey] && Array.isArray(msgObject[kExtraDataKey][kOriginalMessagesKey]);
}

async function CreateEmptySummaryMessage(originalMessages, stContext)
{
	const summary = {
		is_user: false,
		is_system: false,
		mes: "Generating...",
		extra: {}
	};

	switch (gSettings.summaryNameMode)
	{
		case "user":
			summary.name = stContext.name1;
			summary.is_user = true;
			break;
		case "character":
			summary.name = stContext.name2;
			break;
		case "custom":
		default:
			summary.name = gSettings.summaryName;
			break;
	}

	summary[kExtraDataKey] = {};
	summary[kExtraDataKey][kOriginalMessagesKey] = originalMessages;
	summary[kExtraDataKey][kMessageEstimatedTokenCountKey] = await Promise.all(originalMessages.map(item => stContext.getTokenCountAsync(item.mes)));

	return summary;
}

async function BringIntoView(msgIndex)
{
	if (!gSettings.autoScroll)
		return;

	// The ST scroll command is not reliable without a short delay.
	await Sleep(100);

	const stContext = SillyTavern.getContext();
	await stContext.executeSlashCommandsWithOptions(`/chat-scrollto ${msgIndex}`);
}

async function SwapToSummaryProfile(stContext, icsInstance)
{
	const apiMode = stContext.mainApi?.toLowerCase();
	const presetName = gSettings?.apiPresets?.[apiMode] ?? "";

	let useDifferentProfile = gSettings.useDifferentProfile && gSettings.profileName !== "" && gSettings.profileName !== "<None>" && icsInstance.connProfEnabled;
	let useDifferentApiPreset = gSettings.useDifferentApiPreset && presetName !== "" && icsInstance.connProfEnabled;

	let success = true;

	let prevProfile = "";
	let prevPreset = "";
	if (useDifferentProfile)
	{
		prevProfile = (await stContext.executeSlashCommandsWithOptions("/profile")).pipe;

		const swapResult = await stContext.executeSlashCommandsWithOptions("/profile " + gSettings.profileName);
		stContext = SillyTavern.getContext(); // Update context just in case
		if (swapResult.isError)
		{
			ShowError("Failed to swap connection profile to:\n" + gSettings.profileName + "\nGeneration Aborted.");
			success = false;
		}
	}

	if (useDifferentApiPreset && success)
	{
		const presetManager = stContext.getPresetManager();
		prevPreset = presetManager.getSelectedPresetName();

		const swapResult = await stContext.executeSlashCommandsWithOptions("/preset " + presetName);
		stContext = SillyTavern.getContext(); // Update context just in case
		if (swapResult.isError)
		{
			ShowError("Failed to swap API Preset " + apiMode + " to:\n" + presetName + "\nGeneration Aborted.");
			success = false;
		}
	}

	return { success, useDifferentProfile, prevProfile, useDifferentApiPreset, prevPreset };
}

async function SwapBackFromSummaryProfile(stContext, profileSwap)
{
	if (profileSwap.useDifferentProfile)
	{
		const swapResult = await stContext.executeSlashCommandsWithOptions("/profile " + profileSwap.prevProfile);
		if (swapResult.isError)
		{
			ShowError("Failed to restore connection profile to:\n" + gSettings.profileName + "\nPlease check the profile manually.");
		}
	}

	if (profileSwap.useDifferentApiPreset)
	{
		const swapResult = await stContext.executeSlashCommandsWithOptions("/preset " + profileSwap.prevPreset);
		if (swapResult.isError)
		{
			ShowError("Failed to restore preset to:\n" + gSettings.profileName + "\nPlease check the preset manually.");
		}
	}
}

async function PopulateSummaryMessage(stContext, summaryMsg, msgText, msgReasoning)
{
	const icsInstance = GetICSInstance();
	const runRegex = (icsInstance.regexEnabled && gSettings.regexPostGenerate);

	if (msgText != null)
		summaryMsg.mes = runRegex ? getRegexedString(msgText, regex_placement.AI_OUTPUT, { isPrompt: false, isEdit: true, depth: 0 }) : msgText;

	if (msgReasoning != null)
		summaryMsg.extra.reasoning = runRegex ? getRegexedString(msgReasoning, regex_placement.REASONING, { isPrompt: false, isEdit: true, depth: 0 }) : msgReasoning;

	summaryMsg.send_date = getMessageTimeStamp();
	summaryMsg.extra.api = getGeneratingApi();
	summaryMsg.extra.model = getGeneratingModel();
	summaryMsg.extra.token_count = await stContext.getTokenCountAsync(summaryMsg.mes);
}

async function CreateScene(action = "ask")
{
	let stContext = SillyTavern.getContext();
	const selection = GetSelection(stContext);
	if (!IsValidRangeSelection(selection))
		return false;

	const icsInstance = GetICSInstance()
	if (icsInstance.operationLock)
		return false;

	icsInstance.operationLock = true;
	stContext.deactivateSendButtons();

	const cleanup = () =>
	{
		stContext.activateSendButtons();
		icsInstance.operationLock = false;
	};

	let profileSwap = null;

	try
	{
		const sceneSource = BuildSceneSource(stContext.chat, selection.start, selection.end);
		if (!sceneSource.ok)
		{
			ShowError("Failed to prepare Scene source.\n" + sceneSource.error);
			cleanup();
			return false;
		}

		const fingerprint = await ComputeFingerprint(sceneSource.messages);

		const target = await loadTargetLorebook(stContext);

		const existingRecord = getChronicleMetadata(stContext).find(rec =>
			rec.lorebookName === target.lorebookName
			&& rec.entryUid !== null && rec.entryUid !== undefined
			&& rec.start === selection.start
			&& rec.end === selection.end
			&& rec.fingerprint === fingerprint);

		const decision = decideSceneAction({
			lorebookData: target.lorebookData,
			existingRecord: existingRecord ?? null,
			confirmOverwrite: action === "overwrite",
			createNewEntry: action === "create",
		});

		let entry = null;
		if (decision.action === "error")
		{
			ShowError(decision.message);
			cleanup();
			return false;
		}
		else if (decision.action === "await_confirmation")
		{
			cleanup();

			const overwrite = await stContext.Popup.show.confirm(
				"This range matches an existing Scene. Overwrite it?",
				"",
				{ okButton: "Overwrite", cancelButton: "Cancel" });

			if (overwrite)
			{
				await CreateScene("overwrite");
				return true;
			}

			const createNewEntry = await stContext.Popup.show.confirm(
				"Create a new Entry instead?",
				"",
				{ okButton: "Create New Entry", cancelButton: "Cancel" });

			if (createNewEntry)
				await CreateScene("create");

			return true;
		}
		else if (decision.action === "overwrite")
		{
			entry = decision.entry;
		}

		profileSwap = await SwapToSummaryProfile(stContext, icsInstance);
		if (!profileSwap.success)
		{
			cleanup();
			return false;
		}

		const sourceMetadata = {
			start: selection.start,
			end: selection.end,
			fingerprint,
		};

		if (!entry)
		{
			entry = createDraftEntry(target.lorebookName, target.lorebookData, sourceMetadata);
			await saveDisabledDraft(target.lorebookName, target.lorebookData);
		}

		const { promptOk, promptMsg, promptError } = await MakeSummaryPrompt(selection.start, stContext.chat.length - (selection.end + 1), sceneSource.messages, stContext, gSettings);
		if (!promptOk)
		{
			ShowError("Failed to make Scene prompt.\n" + promptError);
			await SwapBackFromSummaryProfile(stContext, profileSwap);
			cleanup();
			return false;
		}

		const genStart = await StartGenerate(stContext, promptMsg, gSettings.tokenLimit);
		const genResponse = await FinishGenerate(stContext, genStart);

		if (!genResponse.isOk || !genResponse.mainMsg)
		{
			await saveDisabledDraft(target.lorebookName, target.lorebookData);
			ShowError("Scene generation failed. A disabled draft was saved to the Chat Lorebook for inspection.");
			await SwapBackFromSummaryProfile(stContext, profileSwap);
			cleanup();
			return false;
		}

		const title = genResponse.mainMsg.trim().split("\n")[0].slice(0, 60) || "Untitled Scene";
		await commitSceneEntry(stContext, target, entry, {
			title,
			content: genResponse.mainMsg,
			start: selection.start,
			end: selection.end,
			fingerprint,
		});

		await stContext.eventSource.emit("ICS_SceneCreated", {
			lorebookName: target.lorebookName,
			entryUid: entry.uid,
			start: selection.start,
			end: selection.end,
			fingerprint,
		});

		ClearSelection(stContext, false);
		await SwapBackFromSummaryProfile(stContext, profileSwap);
		cleanup();
		return true;
	}
	catch (e)
	{
		if (profileSwap)
			await SwapBackFromSummaryProfile(stContext, profileSwap);

		if (e instanceof ChronicleLorebookError)
		{
			const code = e.code;
			if (code === kChronicleErrorCodes.NO_CHAT_LOREBOOK)
				ShowError("No Chat Lorebook is bound to the current chat. Chronicle requires a Chat Lorebook.");
			else if (code === kChronicleErrorCodes.LOREBOOK_LOAD_FAILED)
				ShowError("Failed to load the Chat Lorebook.\n" + e.message);
			else if (code === kChronicleErrorCodes.ENTRY_NOT_OWNED)
				ShowError("The target Entry is not owned by Chronicle. It will not be modified.");
			else
				ShowError("Chronicle Lorebook error: " + e.message);
		}
		else
		{
			ShowError("Failed to create Scene.\n" + (e?.message ?? e));
		}
		cleanup();
		return false;
	}
}

async function GenerateSummaryAI()
{
	let stContext = SillyTavern.getContext();
	const selection = GetSelection(stContext);
	if (!IsValidRangeSelection(selection))
		return false;

	const icsInstance = GetICSInstance()
	if (icsInstance.operationLock)
		return false;

	icsInstance.operationLock = true;
	stContext.deactivateSendButtons();

	const profileSwap = await SwapToSummaryProfile(stContext, icsInstance);

	if (!profileSwap.success)
	{
		stContext.activateSendButtons();
		icsInstance.operationLock = false;
		return false;
	}

	const originalMessages = stContext.chat.slice(selection.start, selection.end + 1);
	const sceneSource = BuildSceneSource(stContext.chat, selection.start, selection.end);
	if (!sceneSource.ok)
	{
		ShowError("Failed to prepare Scene source.\n" + sceneSource.error);
		stContext.activateSendButtons();
		icsInstance.operationLock = false;
		return false;
	}
	const { promptOk, promptMsg, promptError } = await MakeSummaryPrompt(selection.start, stContext.chat.length - (selection.end + 1), sceneSource.messages, stContext, gSettings);

	if (!promptOk)
	{
		ShowError("Failed to make summary prompt.\n" + promptError);
		stContext.activateSendButtons();
		icsInstance.operationLock = false;
		return false;
	}

	let genStart = await StartGenerate(stContext, promptMsg, gSettings.tokenLimit);

	const newSummaryMsg = await CreateEmptySummaryMessage(originalMessages, stContext);

	stContext.chat.splice(selection.start, originalMessages.length);
	stContext.chat.splice(selection.start, 0, newSummaryMsg);

	const chatReload1 = await SaveAndReloadChat(stContext, "Failed to Save and Reload chat. Summary generation could not be completed. Refreshing the page is recommended.");
	if (!chatReload1)
	{
		await FinishGenerate(stContext, genStart);
		await SwapBackFromSummaryProfile(stContext, profileSwap);

		stContext.activateSendButtons();
		icsInstance.operationLock = false;

		return false;
	}

	await BringIntoView(selection.start);

	{
		const summaryMsgElement = document.querySelector(`.mes[mesid="${selection.start}"]`);
		if (summaryMsgElement)
		{
			const mesTextElement = summaryMsgElement.querySelector(".mes_text");
			if (mesTextElement)
			{
				const spinner = MakeSpinner();
				mesTextElement.innerHTML = "";
				mesTextElement.appendChild(spinner);
			}
		}
	}

	let genResponse = await FinishGenerate(stContext, genStart);

	await PopulateSummaryMessage(stContext, stContext.chat[selection.start], genResponse.mainMsg, genResponse.reasoning);

	await stContext.eventSource.emit("ICS_SummaryAdded", { msgIndex: selection.start, originalMessages: originalMessages, isManual: false, isRegenerate: false });

	ClearSelection(stContext, false);

	const chatReload2 = await SaveAndReloadChat(stContext, "Failed to Save and Reload chat. Summary could not be saved. Refreshing the page is recommended.");

	await SwapBackFromSummaryProfile(stContext, profileSwap);

	stContext.activateSendButtons();
	icsInstance.operationLock = false;

	if (chatReload2)
		BringIntoView(selection.start);

	return genResponse.isOk && chatReload2;
}

async function GenerateSummaryManual()
{
	const stContext = SillyTavern.getContext();
	const selection = GetSelection(stContext);
	if (!IsValidRangeSelection(selection))
		return false;

	const icsInstance = GetICSInstance();
	if (icsInstance.operationLock)
		return false;

	icsInstance.operationLock = true;

	const originalMessages = stContext.chat.slice(selection.start, selection.end + 1);

	const newSummaryMsg = await CreateEmptySummaryMessage(originalMessages, stContext);
	newSummaryMsg.mes = "_Manual Summary_\n_Edit and replace this message with a summary_";
	newSummaryMsg.send_date = getMessageTimeStamp();
	newSummaryMsg.extra.api = "custom";
	newSummaryMsg.extra.model = "Inline Chronicle Scenes Extension - Manual Summary";
	newSummaryMsg.extra.token_count = await stContext.getTokenCountAsync(newSummaryMsg.mes);

	stContext.chat.splice(selection.start, originalMessages.length);
	stContext.chat.splice(selection.start, 0, newSummaryMsg);

	await stContext.eventSource.emit("ICS_SummaryAdded", { msgIndex: selection.start, originalMessages: originalMessages, isManual: true, isRegenerate: false });

	ClearSelection(stContext, false);

	const chatReload = await SaveAndReloadChat(stContext, "Failed to Save and Reload chat. Summary could not be saved. Refreshing the page is recommended.");

	if (chatReload)
		BringIntoView(selection.start);
	icsInstance.operationLock = false;

	return chatReload;
}

async function RegenerateSummary(msgIndex)
{
	let stContext = SillyTavern.getContext();

	const summaryMsg = GetMessageByIndex(msgIndex, stContext);
	if (!HasOriginalMessages(summaryMsg))
		return;

	const icsInstance = GetICSInstance()
	if (icsInstance.operationLock)
		return;

	icsInstance.operationLock = true;
	stContext.deactivateSendButtons();

	const profileSwap = await SwapToSummaryProfile(stContext, icsInstance);

	if (!profileSwap.success)
	{
		stContext.activateSendButtons();
		icsInstance.operationLock = false;
		return;
	}

	const originalMessages = summaryMsg[kExtraDataKey][kOriginalMessagesKey];
	const legacySource = await BuildLegacySummarySource(originalMessages, stContext.chat.length - (msgIndex + 1), stContext, icsInstance, gSettings, getRegexedString, regex_placement);
	const { promptOk, promptMsg, promptError } = await MakeSummaryPrompt(msgIndex, stContext.chat.length - (msgIndex + 1), legacySource, stContext, gSettings);

	if (!promptOk)
	{
		ShowError("Failed to make summary prompt.\n" + promptError);
		stContext.activateSendButtons();
		icsInstance.operationLock = false;
		return
	}

	let genStart = await StartGenerate(stContext, promptMsg, gSettings.tokenLimit);

	summaryMsg[kExtraDataKey][kMessageEstimatedTokenCountKey] = await Promise.all(originalMessages.map(item => stContext.getTokenCountAsync(item.mes)));

	const summaryMsgElement = document.querySelector(`.mes[mesid="${msgIndex}"]`);
	if (summaryMsgElement)
	{
		const reasoningElement = summaryMsgElement.querySelector(".mes_reasoning_details");
		if (reasoningElement)
			reasoningElement.remove();

		const mesTextElement = summaryMsgElement.querySelector(".mes_text");
		if (mesTextElement)
		{
			const spinner = MakeSpinner();
			mesTextElement.innerHTML = "";
			mesTextElement.appendChild(spinner);
		}
	}

	let genResponse = await FinishGenerate(stContext, genStart);

	await PopulateSummaryMessage(stContext, summaryMsg, genResponse.mainMsg, genResponse.reasoning);

	await stContext.eventSource.emit("ICS_SummaryAdded", { msgIndex: msgIndex, originalMessages: originalMessages, isManual: false, isRegenerate: true });

	await SaveAndReloadChat(stContext, "Failed to Save and Reload chat. New Summary could not be saved. Refreshing the page is recommended.");

	await SwapBackFromSummaryProfile(stContext, profileSwap);

	stContext.activateSendButtons();
	icsInstance.operationLock = false;

	BringIntoView(msgIndex);
}

const kMsgActionButtons = [
	{
		className: "ics_msg_btn_selectEnd",
		icon: "fa-arrow-right-to-bracket",
		title: "Select Summary End",

		async OnClick(msgIndex)
		{
			if (IsOperationLockEngaged())
				return;

			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			selection.end = msgIndex;
			RefreshAllMessageButtons();

			await stContext.eventSource.emit("ICS_EndMsgSelected", { msgIndex });
		},

		GetColor(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			if (selection.end === null)
				return kMsgBtnColours.default;
			if (msgIndex === selection.end)
				return kMsgBtnColours.selected;
			if (IsMsgInRange(msgIndex, selection))
				return kMsgBtnColours.between;
			return kMsgBtnColours.default;
		}
	},
	{
		className: "ics_msg_btn_selectStart",
		icon: "fa-arrow-right-from-bracket",
		title: "Select Summary Start",

		async OnClick(msgIndex)
		{
			if (IsOperationLockEngaged())
				return;

			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			selection.start = msgIndex;
			RefreshAllMessageButtons();

			await stContext.eventSource.emit("ICS_StartMsgSelected", { msgIndex });
		},

		GetColor(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			if (selection.start === null)
				return kMsgBtnColours.default;
			if (msgIndex === selection.start)
				return kMsgBtnColours.selected;
			if (IsMsgInRange(msgIndex, selection))
				return kMsgBtnColours.between;
			return kMsgBtnColours.default;
		}
	},
	{
		className: "ics_msg_btn_clearSel",
		icon: "fa-broom",
		title: "Clear Selection",

		ShowCondition(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			return IsMsgInRange(msgIndex, selection) || selection.start === msgIndex || selection.end === msgIndex;
		},

		async OnClick(msgIndex)
		{
			if (IsOperationLockEngaged())
				return;

			const stContext = SillyTavern.getContext();
			ClearSelection(stContext);

			await stContext.eventSource.emit("ICS_SelectionCleared", {});
		},

		GetColor(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			const canClear = selection.start !== null || selection.end !== null;
			return canClear ? kMsgBtnColours.clearable : kMsgBtnColours.default;
		}
	},
	{
		className: "ics_msg_btn_summarise",
		icon: "fa-robot",
		title: "Summarise (AI) [Legacy]",

		ShowCondition(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			return IsMsgInRange(msgIndex, selection);
		},

		async OnClick(msgIndex)
		{
			await GenerateSummaryAI();
		},

		GetColor(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			const valid = selection.start !== null && selection.end !== null && selection.end > selection.start;
			return valid ? kMsgBtnColours.selected : kMsgBtnColours.default;
		}
	},
	{
		className: "ics_msg_btn_createScene",
		icon: "fa-book-bookmark",
		title: "Create Scene",

		ShowCondition(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			return IsMsgInRange(msgIndex, selection);
		},

		async OnClick(msgIndex)
		{
			await CreateScene(false);
		},

		GetColor(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			const valid = selection.start !== null && selection.end !== null && selection.end > selection.start;
			return valid ? kMsgBtnColours.selected : kMsgBtnColours.default;
		}
	},
	{
		className: "ics_msg_btn_summarise_manual",
		icon: "fa-user-tag",
		title: "Summarise (Manual) [Legacy]",

		ShowCondition(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			return IsMsgInRange(msgIndex, selection);
		},

		async OnClick(msgIndex)
		{
			await GenerateSummaryManual();
		},

		GetColor(msgIndex)
		{
			const stContext = SillyTavern.getContext();
			const selection = GetSelection(stContext);
			const valid = selection.start !== null && selection.end !== null && selection.end > selection.start;
			return valid ? kMsgBtnColours.selected : kMsgBtnColours.default;
		}
	},
];

const kHeaderButtons = [
	{
		className: "ics_hrd_btn_restore",
		icon: "fa-file-arrow-up",
		title: "Restore Original and Delete Summary",

		async OnClick(msgIndex)
		{
			const icsInstance = GetICSInstance()
			if (icsInstance.operationLock)
				return;

			const stContext = SillyTavern.getContext();

			icsInstance.operationLock = true;
			stContext.deactivateSendButtons();

			await stContext.eventSource.emit("ICS_RestoreOriginalsBegin", { msgIndex });

			const summaryMsg = GetMessageByIndex(msgIndex, stContext);

			if (HasOriginalMessages(summaryMsg))
			{
				let originals = summaryMsg[kExtraDataKey][kOriginalMessagesKey];

				stContext.chat.splice(msgIndex + 1, 0, ...originals);
				stContext.chat.splice(msgIndex, 1);
			}

			ClearSelection(stContext, false);

			await stContext.eventSource.emit("ICS_RestoreOriginalsEnd", { msgIndex });

			await SaveAndReloadChat(stContext, "Failed to Save and Reload chat. Original Messages could not be restored. Refreshing the page is recommended.");

			stContext.activateSendButtons();
			icsInstance.operationLock = false;

			BringIntoView(msgIndex);
		}
	},
	{
		className: "ics_hdr_btn_regenerate",
		icon: "fa-robot",
		title: "Re-Summarise (AI)",

		async OnClick(msgIndex)
		{
			await RegenerateSummary(msgIndex);
		}
	},
];

function RefreshAllMessageButtons()
{
	document.querySelectorAll(".mes").forEach(node =>
	{
		const msgId = Number(node.getAttribute("mesid"));
		if (!isNaN(msgId))
			RefreshMessageElements(node, msgId);
	});
}

function RefreshMessageElements(messageDiv, msgIndex)
{
	const stContext = SillyTavern.getContext();

	const msgObject = GetMessageByIndex(msgIndex, stContext);
	if (!msgObject)
		return;

	kMsgActionButtons.forEach(def =>
	{
		const msgButton = messageDiv.querySelector("." + def.className);
		if (msgButton)
		{
			msgButton.style.display = (def.ShowCondition && !def.ShowCondition(msgIndex)) ? "none" : null;
			msgButton.style.color = def.GetColor ? def.GetColor(msgIndex) : kMsgBtnColours.default;
		}
	});

	const existingOrigMsgDiv = messageDiv.querySelector(".ics_original_messages_root");
	if (HasOriginalMessages(msgObject))
	{
		if (existingOrigMsgDiv)
		{
			// Refresh can leave nested markup for another message index.
			if (existingOrigMsgDiv.getAttribute("mesid") != msgIndex)
			{
				existingOrigMsgDiv.remove();
				return;
			}

			const containerElement = messageDiv.querySelector(".ics_messages_container_root");
			if (containerElement)
			{
				if (containerElement.getAttribute("msgCount") != msgObject[kExtraDataKey][kOriginalMessagesKey].length)
				{
					existingOrigMsgDiv.remove();
					return;
				}
			}
		}
		else
		{
			const newOrigMsgDiv = document.createElement("div");
			newOrigMsgDiv.className = "ics_original_messages_root";
			newOrigMsgDiv.setAttribute("mesid", msgIndex);

			newOrigMsgDiv.appendChild(CreateOriginalMessagesContainer(msgIndex, msgObject));

			messageDiv.querySelector(".mes_block")?.appendChild(newOrigMsgDiv);
		}

	}
	else if (existingOrigMsgDiv)
	{
		existingOrigMsgDiv.remove();
	}
}

function GetMessageFromPath(path, stContext)
{
	if (!Array.isArray(path) || path.length === 0)
		return null;

	const [msgIndex, ...subpath] = path;

	let msg = GetMessageByIndex(msgIndex, stContext);
	if (!msg || !HasOriginalMessages(msg))
		return null;

	for (const index of subpath)
	{
		if (!HasOriginalMessages(msg))
			return null;

		msg = msg[kExtraDataKey][kOriginalMessagesKey][index];
		if (!msg)
			return null;
	}

	return msg;
}

function CreateOriginalMessagesContainer(msgIndex, msgObject, depth = 0, path = [])
{
	const originals = (msgObject[kExtraDataKey] && Array.isArray(msgObject[kExtraDataKey][kOriginalMessagesKey]))
		? msgObject[kExtraDataKey][kOriginalMessagesKey]
		: [];

	const containerRoot = document.createElement("div");
	containerRoot.setAttribute("msgCount", originals.length);
	containerRoot.className = "ics_messages_container_root";
	containerRoot.style.borderLeft = `2px solid ${GetDepthColour(depth)}`;
	containerRoot.style.paddingLeft = "2px";

	const containerHeader = document.createElement("div");
	containerHeader.className = "ics_msg_container_header";
	containerHeader.setAttribute("ics-msg-depth", depth);
	containerHeader.setAttribute("ics-msg-index", msgIndex);
	containerHeader.setAttribute("ics-msg-path", JSON.stringify([...path, msgIndex]));
	containerHeader.style.background = `linear-gradient(90deg, ${GetDepthColourWithAlpha(depth, 0.3)}, transparent)`;
	containerHeader.style.border = `1px solid ${GetDepthColourWithAlpha(depth, 0.18)}`;

	const buttonsDiv = document.createElement("div");
	if (depth === 0)
	{
		kHeaderButtons.forEach(def =>
		{
			const btn = document.createElement("div");
			btn.className = `mes_button fa-solid ${def.icon} interactable ${def.className}`;
			btn.setAttribute("mesid", msgIndex);
			btn.title = def.title;
			btn.tabIndex = 0;

			buttonsDiv.appendChild(btn);
		});
	}
	containerHeader.appendChild(buttonsDiv);

	const headerLabel = document.createElement("div");
	let origTokens = 0;
	let visMsg = 0;
	for (let i = 0; i < originals.length; ++i)
	{
		const msg = originals[i];

		if (msg?.is_system)
			continue;

		visMsg++;

		const cachedTokenCount = msgObject?.extra?.[kExtraDataKey]?.[kMessageEstimatedTokenCountKey]?.[i];
		// token_count does include reasoning, which we do not summarise, so only use it on chats where we do our own maths.
		origTokens += Number((cachedTokenCount == null) ? (msg?.extra?.token_count ?? 0) : cachedTokenCount) || 0;
	}
	headerLabel.textContent = `Original Messages: ${visMsg}/${originals.length} used | ~${origTokens} tokens`;

	const expandIcon = document.createElement("div");
	expandIcon.className = "ics_expand_icon mes_button fa-solid fa-caret-right";

	containerHeader.appendChild(headerLabel);
	containerHeader.appendChild(expandIcon);

	const containerContents = document.createElement("div");
	containerContents.className = "ics_msg_container_contents";
	containerContents.setAttribute("ics-msg-depth", depth);

	containerRoot.appendChild(containerHeader);
	containerRoot.appendChild(containerContents);

	return containerRoot;
}
function OrigMsgHeaderSeparator(depth)
{
	const sep = document.createElement("div");
	sep.className = "ics_separator";
	sep.style.background = `${GetDepthColourWithAlpha(depth, 0.22)}`;
	return sep;
}

function CreateOriginalMessageBody(msgIndex, msgObject, stContext, depth = 0, path = [])
{
	const messageRoot = document.createElement("div");
	messageRoot.className = "ics_original_message";
	messageRoot.style.border = `1px solid ${GetDepthColourWithAlpha(depth, 0.22)}`;

	const headerRow = document.createElement("div");
	headerRow.className = "ics_original_message_header flex-container";
	messageRoot.appendChild(headerRow);

	if (!power_user.hideChatAvatars_enabled)
	{
		const avatarImg = document.createElement("img");
		avatarImg.className = "ics_avi_img";
		if (!msgObject.is_user)
		{
			if (msgObject.force_avatar)
				avatarImg.src = msgObject.force_avatar;
			else if (this_chid === undefined)
				avatarImg.src = system_avatar;
			else if (stContext.characters[this_chid] && stContext.characters[this_chid].avatar !== 'none')
				avatarImg.src = stContext.getThumbnailUrl('avatar', stContext.characters[this_chid].avatar);
			else
				avatarImg.src = default_avatar;
		}
		else if (msgObject.is_user && msgObject.force_avatar)
		{
			avatarImg.src = msgObject.force_avatar;
		}
		headerRow.appendChild(avatarImg);

		headerRow.appendChild(OrigMsgHeaderSeparator(depth));
	}

	const msgIndexElem = document.createElement("div");
	msgIndexElem.className = "mesIDDisplay";
	msgIndexElem.textContent = `#${msgIndex}`;
	headerRow.appendChild(msgIndexElem);

	headerRow.appendChild(OrigMsgHeaderSeparator(depth));

	const nameSpan = document.createElement("span");
	nameSpan.className = "name_text";
	nameSpan.textContent = msgObject.name || "Unknown";
	headerRow.appendChild(nameSpan);

	headerRow.appendChild(OrigMsgHeaderSeparator(depth));

	if (power_user.message_token_count_enabled)
	{
		const tokenDisp = document.createElement("div");
		tokenDisp.className = "tokenCounterDisplay";
		tokenDisp.textContent = (msgObject.extra.token_count ?? "--") + "t";
		headerRow.appendChild(tokenDisp);

		headerRow.appendChild(OrigMsgHeaderSeparator(depth));
	}

	if (power_user.timestamps_enabled)
	{
		const timestamp = document.createElement("div");
		timestamp.className = "timestamp";
		const momentDate = timestampToMoment(msgObject.send_date);
		timestamp.textContent = momentDate.isValid() ? momentDate.format('LL LT') : '';
		headerRow.appendChild(timestamp);

		headerRow.appendChild(OrigMsgHeaderSeparator(depth));
	}

	const contentDiv = document.createElement("div");
	contentDiv.className = "ics_mes_text";
	messageRoot.appendChild(contentDiv);

	if (Array.isArray(msgObject.extra?.media) && msgObject.extra.media.length > 0)
	{
		const mediaArray = msgObject.extra.media;
		const requestedIndex = Number.isInteger(msgObject.extra.media_index) ? msgObject.extra.media_index : 0;
		const safeIndex = (requestedIndex >= 0 && requestedIndex < mediaArray.length) ? requestedIndex : 0;

		const mediaItem = mediaArray[safeIndex];
		if (mediaItem?.url)
		{
			const imgElem = document.createElement("img");
			imgElem.className = "ics_mes_img";
			imgElem.src = mediaItem.url;
			contentDiv.appendChild(imgElem);
		}
	}
	else
	{
		contentDiv.innerHTML = stContext.messageFormatting(msgObject.mes || "(empty message)", msgObject.name || "Unknown", msgObject.is_system, msgObject.is_user, 0);
	}

	if (HasOriginalMessages(msgObject))
	{
		messageRoot.appendChild(CreateOriginalMessagesContainer(msgIndex, msgObject, depth + 1, path));
	}

	return messageRoot;
}

function HandleMessagesHeaderClick(containerHeaderDiv)
{
	const stContext = SillyTavern.getContext();

	const msgDepth = Number(containerHeaderDiv.getAttribute("ics-msg-depth"));
	const msgIndex = Number(containerHeaderDiv.getAttribute("ics-msg-index"));
	const pathStr = containerHeaderDiv.getAttribute("ics-msg-path");

	if (isNaN(msgDepth) || isNaN(msgIndex))
		return;

	const containerContents = containerHeaderDiv.parentElement.querySelector(".ics_msg_container_contents");
	if (!containerContents)
		return;

	const expandIcon = containerHeaderDiv.querySelector('.ics_expand_icon');

	if (containerContents.childNodes.length === 0)
	{
		let path;
		try
		{
			path = JSON.parse(pathStr);
		}
		catch (e)
		{
			console.error("[ICS] Failed to parse message path:", e);
			return;
		}

		const msgObject = GetMessageFromPath(path, stContext);
		if (!msgObject)
			return;

		const messages = (msgObject[kExtraDataKey] && Array.isArray(msgObject[kExtraDataKey][kOriginalMessagesKey]))
			? msgObject[kExtraDataKey][kOriginalMessagesKey]
			: [];

		messages.forEach((orgiMsg, origIndex) =>
		{
			const origMsgBody = CreateOriginalMessageBody(origIndex, orgiMsg, stContext, msgDepth + 1, path);
			if (origMsgBody)
				containerContents.appendChild(origMsgBody);
		});

		if (expandIcon)
			expandIcon.className = "ics_expand_icon mes_button fa-solid fa-caret-down";
	}
	else
	{
		containerContents.innerHTML = "";
		if (expandIcon)
			expandIcon.className = "ics_expand_icon mes_button fa-solid fa-caret-right";
	}
}

function MainClickHandler(e)
{
	for (const def of kHeaderButtons)
	{
		const btn = e.target.closest("." + def.className);
		if (btn)
		{
			const msgIndex = Number(btn.getAttribute("mesid"));
			if (!isNaN(msgIndex))
			{
				def.OnClick(msgIndex);
				return;
			}
		}
	}

	const containerHeaderDiv = e.target.closest(".ics_msg_container_header");
	if (containerHeaderDiv)
	{
		HandleMessagesHeaderClick(containerHeaderDiv);
		return;
	}

	const btn = e.target.closest(".mes_button");
	if (!btn)
		return;

	const messageDiv = e.target.closest(".mes");
	if (!messageDiv)
		return;

	const messageId = Number(messageDiv.getAttribute("mesid"));
	if (isNaN(messageId))
		return;

	for (const def of kMsgActionButtons)
	{
		if (btn.classList.contains(def.className))
		{
			def.OnClick(messageId);
			break;
		}
	}
}

async function OnChatChanged(data)
{
	const stContext = SillyTavern.getContext();

	ClearSelection(stContext);

	// Legacy Recovery
	if (gSettings.doLegacyRecovery)
	{
		let didRecover = false;
		for (const msg of stContext.chat)
		{
			if (RecoverOldData(msg))
				didRecover = true;
		}

		if (didRecover)
		{
			ShowWarning("Legacy chat summaries have been recovered.");
			await SaveAndReloadChat(stContext, "Failed to Save and Reload chat while recovering legacy summaries... Well, that's less than ideal.");
		}
	}
}

function OnMoreMsgLoaded(data)
{
	RefreshAllMessageButtons();
}

function OnMainApiChanged(data)
{
	UpdateSettingsUI();
}

async function OnMessageEdited(data)
{
	const msgIdx = Number(data);

	const stContext = SillyTavern.getContext();
	const msg = GetMessageByIndex(msgIdx, stContext);

	if (HasOriginalMessages(msg))
		msg.extra.token_count = await stContext.getTokenCountAsync(msg.mes);
}

async function SummariseCommand(namedArgs, unnamedArgs)
{
	const stContext = SillyTavern.getContext();
	const selection = GetSelection(stContext);

	const idParams = String(unnamedArgs).split(' ');

	selection.start = idParams[0] ? Math.max(0, parseInt(idParams[0], 10)) : null;
	selection.end = idParams[1] ? Math.min(parseInt(idParams[1], 10), stContext.chat.length - 1) : null;

	if (!IsValidRangeSelection(selection))
	{
		toastr.error("[ICS] Invalid message range: " + String(selection.start) + " - " + String(selection.end));
		ClearSelection(stContext);
		return "";
	}

	const manualMode = String(namedArgs.manual).trim().toLowerCase() == "true";
	if (manualMode)
		await GenerateSummaryManual();
	else
		await GenerateSummaryAI();
	return "";
}

async function CreateSceneCommand(namedArgs, unnamedArgs)
{
	const stContext = SillyTavern.getContext();
	const selection = GetSelection(stContext);

	const idParams = String(unnamedArgs).split(' ');

	selection.start = idParams[0] ? Math.max(0, parseInt(idParams[0], 10)) : null;
	selection.end = idParams[1] ? Math.min(parseInt(idParams[1], 10), stContext.chat.length - 1) : null;

	if (!IsValidRangeSelection(selection))
	{
		toastr.error("[ICS] Invalid message range: " + String(selection.start) + " - " + String(selection.end));
		ClearSelection(stContext);
		return "";
	}

	await CreateScene(false);
	return "";
}

async function RestoreCommand(namedArgs, unnamedArgs)
{
	const idParams = String(unnamedArgs).split(' ');
	let numToRestore = idParams[0] ? Math.max(0, parseInt(idParams[0], 10)) : 0;

	const icsInstance = GetICSInstance();
	if (icsInstance.operationLock)
		return "";

	const stContext = SillyTavern.getContext();

	icsInstance.operationLock = true;
	stContext.deactivateSendButtons();

	let didRestore = false;
	while (numToRestore > 0)
	{
		let lastSummary = -1;
		for (let i = stContext.chat.length - 1; i >= 0; --i)
		{
			if (HasOriginalMessages(stContext.chat[i]))
			{
				lastSummary = i;
				break;
			}
		}
		if (lastSummary > -1)
		{
			// TODO: move this into a separate function
			let originals = stContext.chat[lastSummary][kExtraDataKey][kOriginalMessagesKey];

			stContext.chat.splice(lastSummary + 1, 0, ...originals);
			stContext.chat.splice(lastSummary, 1);
			didRestore = true;
		}
		else
		{
			break;
		}

		--numToRestore;
	}

	ClearSelection(stContext, !didRestore);
	if (didRestore)
	{
		await SaveAndReloadChat(stContext, "Failed to Save and Reload chat. Failed to Restore messages. Refreshing the page is recommended.");
	}

	stContext.activateSendButtons();
	icsInstance.operationLock = false;

	return "";
}

async function Experiment1(namedArgs, unnamedArgs)
{
	const idParams = String(unnamedArgs).split(' ');
	const chunkSize = idParams[0] ? Math.max(2, parseInt(idParams[0], 10)) : 2;

	const manualMode = String(namedArgs.manual).trim().toLowerCase() == "true";

	while (true)
	{
		const stContext = SillyTavern.getContext();
		const selection = GetSelection(stContext);

		let lastSummary = -1;
		for (let i = stContext.chat.length - 1; i >= 0; --i)
		{
			if (HasOriginalMessages(stContext.chat[i]))
			{
				lastSummary = i;
				break;
			}
		}

		// Count summarisable messages, skipping over hidden messages
		let summaryFrom = lastSummary + 1;
		let summaryTo = summaryFrom;
		let messageCount = 0;
		for (let i = summaryFrom; (i < stContext.chat.length) && (messageCount < chunkSize); ++i)
		{
			if (!stContext.chat[i].is_system)
				++messageCount;

			summaryTo = i;
		}

		// Not Enough Messages
		if (messageCount < chunkSize)
			break;

		// Count reamining messages, skipping over hidden messages
		let remainingMessages = 0;
		for (let i = summaryTo + 1; i < stContext.chat.length; ++i)
		{
			if (!stContext.chat[i].is_system)
				++remainingMessages;
		}

		// Not Enough Messages
		if (remainingMessages < chunkSize)
			break;

		selection.start = summaryFrom;
		selection.end = summaryTo;

		let isOk = true;
		if (manualMode)
			isOk = await GenerateSummaryManual();
		else
			isOk = await GenerateSummaryAI();

		if (!isOk)
			break;
	}

	return "";
}

async function Experiment2(namedArgs, unnamedArgs)
{
	const idParams = String(unnamedArgs).split(' ');
	const chunkSize = idParams[0] ? Math.max(2, parseInt(idParams[0], 10)) : 2;

	const manualMode = String(namedArgs.manual).trim().toLowerCase() == "true";

	while (true)
	{
		const stContext = SillyTavern.getContext();
		const selection = GetSelection(stContext);

		// Count summarisable messages, skipping over hidden messages
		let summaryFrom = 0;
		let summaryTo = summaryFrom;
		let messageCount = 0;
		for (let i = summaryFrom; (i < stContext.chat.length) && (messageCount < chunkSize); ++i)
		{
			if (!stContext.chat[i].is_system)
				++messageCount;

			summaryTo = i;
		}

		// Not Enough Messages
		if (messageCount < chunkSize)
			break;

		// Count reamining messages, skipping over hidden messages
		let remainingMessages = 0;
		for (let i = summaryTo + 1; i < stContext.chat.length; ++i)
		{
			if (!stContext.chat[i].is_system)
				++remainingMessages;
		}

		// Not Enough Messages
		if (remainingMessages < chunkSize)
			break;

		selection.start = summaryFrom;
		selection.end = summaryTo;

		let isOk = true;
		if (manualMode)
			isOk = await GenerateSummaryManual();
		else
			isOk = await GenerateSummaryAI();

		if (!isOk)
			break;
	}

	return "";
}

async function InitializeExtension()
{
	const stContext = SillyTavern.getContext();
	const icsInstance = GetICSInstance();
	console.log("[ICS] Initialization started", {
		chatLength: stContext?.chat?.length ?? null,
		mainApi: stContext?.mainApi ?? null,
		hasChatMetadata: !!stContext?.chatMetadata,
	});

	await LoadSettings(stContext);
	console.log("[ICS] Initialization step complete: settings loaded");

	const settingsHtml = await $.get(kSettingsFile);
	console.log("[ICS] Initialization step complete: settings HTML loaded");

	const $extensions = $("#extensions_settings");
	const $existing = $extensions.find(".inline-chronicle-settings");
	if ($existing.length > 0)
		$existing.replaceWith(settingsHtml);
	else
		$extensions.append(settingsHtml);

	await UpdateSettingsUI();
	console.log("[ICS] Initialization step complete: settings UI updated");

	SetupOnSettingChangeEvents();
	console.log("[ICS] Initialization step complete: settings events registered");

	const templateContainer = document.querySelector("#message_template .mes_buttons .extraMesButtons");
	if (templateContainer)
	{
		kMsgActionButtons.forEach(def =>
		{
			if (templateContainer.querySelector("." + def.className))
				return;

			const btn = document.createElement("div");
			btn.className = `mes_button fa-solid ${def.icon} interactable ${def.className}`;
			btn.title = def.title;
			btn.tabIndex = 0;
			btn.style.color = kMsgBtnColours.default;

			templateContainer.prepend(btn);
		});
		console.log("[ICS] Initialization step complete: message buttons registered");
	}
	else
	{
		console.error("[ICS] Could not find message template to inject buttons");
	}

	// Chat Observer
	const chatContainer = document.getElementById("chat");
	if (chatContainer)
	{
		if (icsInstance.chatObs)
			icsInstance.chatObs.disconnect();

		icsInstance.chatObs = new MutationObserver(mutations =>
		{
			for (const m of mutations)
			{
				for (const node of m.addedNodes)
				{
					if (node.classList?.contains("mes"))
					{
						const msgId = Number(node.getAttribute("mesid"));
						if (!isNaN(msgId))
							RefreshMessageElements(node, msgId);
					}
				}
			}
		});

		icsInstance.chatObs.observe(chatContainer, { childList: true, subtree: true });
		console.log("[ICS] Initialization step complete: chat observer registered");
	}
	else
	{
		console.error("[ICS] Failed to setup Observer.")
	}

	// Other Events
	const kEventsToRegister = [
		{ type: stContext.eventTypes.CHAT_CHANGED, handler: OnChatChanged },
		{ type: stContext.eventTypes.MORE_MESSAGES_LOADED, handler: OnMoreMsgLoaded },
		{ type: stContext.eventTypes.MAIN_API_CHANGED, handler: OnMainApiChanged },
		{ type: stContext.eventTypes.MESSAGE_EDITED, handler: OnMessageEdited },
	];

	for (const { type, handler } of kEventsToRegister)
	{
		const flagName = `evt_${type}_registered`;
		if (!icsInstance[flagName])
		{
			stContext.eventSource.on(type, handler);
			icsInstance[flagName] = true;
		}
	}
	console.log("[ICS] Initialization step complete: SillyTavern events registered");

	document.removeEventListener("click", MainClickHandler);
	document.addEventListener("click", MainClickHandler);
	console.log("[ICS] Initialization step complete: click handler registered");

	stContext.SlashCommandParser.addCommandObject(stContext.SlashCommand.fromProps({
		name: "ics-summarise",
		callback: SummariseCommand,
		namedArgumentList: [
			stContext.SlashCommandNamedArgument.fromProps({
				name: 'manual',
				description: 'Insert manual summary message instead of using AI.',
				typeList: stContext.ARGUMENT_TYPE.BOOLEAN,
				defaultValue: 'false',
			}),
		],
		unnamedArgumentList: [
			stContext.SlashCommandArgument.fromProps({
				description: 'First message index',
				typeList: stContext.ARGUMENT_TYPE.NUMBER,
				isRequired: true,
			}),
			stContext.SlashCommandArgument.fromProps({
				description: 'Last message index',
				typeList: stContext.ARGUMENT_TYPE.NUMBER,
				isRequired: true,
			}),
		],
		helpString: `
		<div>
			Summarise the specified range of messages using AI. Inclusive range, must be at least 2 mesages long.
		</div>
		<div>
			<strong>Examples:</strong>
			<pre><code class="language-stscript">/ics-summarise 8 16</code></pre>
			<pre><code class="language-stscript">/ics-summarise manual=true 10 20</code></pre>
		</div>
		`
	}));

	stContext.SlashCommandParser.addCommandObject(stContext.SlashCommand.fromProps({
		name: "ics-create-scene",
		callback: CreateSceneCommand,
		unnamedArgumentList: [
			stContext.SlashCommandArgument.fromProps({
				description: 'First message index',
				typeList: stContext.ARGUMENT_TYPE.NUMBER,
				isRequired: true,
			}),
			stContext.SlashCommandArgument.fromProps({
				description: 'Last message index',
				typeList: stContext.ARGUMENT_TYPE.NUMBER,
				isRequired: true,
			}),
		],
		helpString: `
		<div>
			Create a Chronicle Scene from the specified range of messages using AI. Inclusive range, must be at least 2 messages long.
		</div>
		<div>
			<strong>Examples:</strong>
			<pre><code class="language-stscript">/ics-create-scene 8 16</code></pre>
		</div>
		`
	}));

	stContext.SlashCommandParser.addCommandObject(stContext.SlashCommand.fromProps({
		name: "ics-restore",
		callback: RestoreCommand,
		unnamedArgumentList: [
			stContext.SlashCommandArgument.fromProps({
				description: 'Summaries to restore',
				typeList: stContext.ARGUMENT_TYPE.NUMBER,
				isRequired: true,
			}),
		],
		helpString: `
		<div>
			Restore original messages from specified number of latest summaries.
		</div>
		<div>
			<strong>Examples:</strong>
			<pre><code class="language-stscript">/ics-restore 3</code></pre>
		</div>
		`
	}));

	stContext.SlashCommandParser.addCommandObject(stContext.SlashCommand.fromProps({
		name: "ics-experimental-summarise-linear",
		callback: Experiment1,
		namedArgumentList: [
			stContext.SlashCommandNamedArgument.fromProps({
				name: 'manual',
				description: 'Insert manual summary message instead of using AI.',
				typeList: stContext.ARGUMENT_TYPE.BOOLEAN,
				defaultValue: 'false',
			}),
		],
		unnamedArgumentList: [
			stContext.SlashCommandArgument.fromProps({
				description: 'Param',
				typeList: stContext.ARGUMENT_TYPE.NUMBER,
				isRequired: true,
			}),
		],
		helpString: `
		<div>
			Experimental 1 - Summarise All Linear - Use at your own risk!
		</div>
		<div>
			<strong>Examples:</strong>
			<pre><code class="language-stscript">/ics-experimental-summarise-linear 10</code></pre>
			<pre><code class="language-stscript">/ics-experimental-summarise-linear manual=true 10</code></pre>
		</div>
		`
	}));

	stContext.SlashCommandParser.addCommandObject(stContext.SlashCommand.fromProps({
		name: "ics-experimental-summarise-stacked",
		callback: Experiment2,
		namedArgumentList: [
			stContext.SlashCommandNamedArgument.fromProps({
				name: 'manual',
				description: 'Insert manual summary message instead of using AI.',
				typeList: stContext.ARGUMENT_TYPE.BOOLEAN,
				defaultValue: 'false',
			}),
		],
		unnamedArgumentList: [
			stContext.SlashCommandArgument.fromProps({
				description: 'Param',
				typeList: stContext.ARGUMENT_TYPE.NUMBER,
				isRequired: true,
			}),
		],
		helpString: `
		<div>
			Experimental 2 - Summarise All Stacked - Use at your own risk!
		</div>
		<div>
			<strong>Examples:</strong>
			<pre><code class="language-stscript">/ics-experimental-summarise-stacked 10</code></pre>
			<pre><code class="language-stscript">/ics-experimental-summarise-stacked manual=true 10</code></pre>
		</div>
		`
	}));

	console.log("[ICS] Initialization step complete: Slash commands registered");
	console.log("[ICS] Inline Chronicle Scenes - Ready");
}

jQuery(() =>
{
	console.log("[ICS] DOM ready callback entered");
	InitializeExtension().catch(error =>
	{
		console.error("[ICS] Initialization failed:", error);
		globalThis.toastr?.error?.("[ICS] Initialization failed. See the browser console for details.");
	});
});
