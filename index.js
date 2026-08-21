const kMsgBtnColours = {
	default: null,
	selected: "#4CAF50",
	between: "#FFEB3B",
	clearable: "#2196F3",
};

import { getGeneratingApi, getGeneratingModel } from "../../../../script.js";
import { getMessageTimeStamp } from '../../../../scripts/RossAscends-mods.js';

import
{
	kSettingsFile,
	kExtraDataKey,
	ShowError,
	ShowWarning,
	Sleep,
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
}

function MainClickHandler(e)
{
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
}

function OnMoreMsgLoaded(data)
{
	RefreshAllMessageButtons();
}

function OnMainApiChanged(data)
{
	UpdateSettingsUI();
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
