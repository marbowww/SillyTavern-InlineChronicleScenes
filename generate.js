import { getRegexedString, regex_placement } from "../../../extensions/regex/engine.js";
import { extractReasoningFromData } from '../../../../scripts/reasoning.js';
import { sendOpenAIRequest } from '../../../../scripts/openai.js';
import { amount_gen, createRawPrompt } from "../../../../script.js";
import { generateTextGenWithStreaming, getTextGenGenerationData } from '../../../../scripts/textgen-settings.js';
import { BuildSceneSource, BuildLegacySummarySource } from './scene-source.js';

import
{
	GetICSInstance,
	GetContextSize,
	GetMessageByIndex,
	SafeJsonStringify,
} from './common.js';

export { BuildSceneSource, BuildLegacySummarySource } from './scene-source.js';

export async function MakeSummaryPrompt(msgIndex, numMsgAfterSummary, sceneSource, stContext, icsSettings)
{
	const icsInstance = GetICSInstance();

	let [ctxOk, ctxSize, resSize] = GetContextSize(stContext);

	if (!ctxOk)
		return { promptOk: false, promptText: "", promptError: "Could not get context size." };

	if (icsSettings.tokenLimit > 0)
		resSize = icsSettings.tokenLimit;

	const maxPromptSize = ctxSize - resSize;
	let remainingSize = maxPromptSize;

	const mainPromptMsg = {
		content: icsSettings.startPrompt + "\n" + icsSettings.historicalContextStartMarker,
		role: "user" };
	const startPromptTokenCount = await stContext.getTokenCountAsync(mainPromptMsg.content);
	remainingSize -= startPromptTokenCount;

	const midPromptMsg = {
		content: icsSettings.historicalContextEndMarker + "\n" + ((icsSettings.midPrompt !== "") ? "\n" + icsSettings.midPrompt : "") + "\n" + icsSettings.summariseStartMarker,
		role: "user" };
	const midPromptToekenCount = await stContext.getTokenCountAsync(midPromptMsg.content);
	remainingSize -= midPromptToekenCount;

	const endPromptMsg = {
		content: icsSettings.summariseEndMarker + ((icsSettings.endPrompt !== "") ? "\n" + icsSettings.endPrompt : ""),
		role: "user" };
	const endPromptTokenCount = await stContext.getTokenCountAsync(endPromptMsg.content);
	remainingSize -= endPromptTokenCount

	const instructionTokenTotal = startPromptTokenCount + midPromptToekenCount + endPromptTokenCount;

	if (remainingSize < 0)
		return {
			promptOk: false,
			promptText: "",
			promptError: "Prompt instructions too big for context:\nReserved for reply: " + resSize
				+ ";\nStart Prompt: " + startPromptTokenCount
				+ ";\nMid Prompt: " + midPromptToekenCount
				+ ";\nEnd Prompt: " + endPromptTokenCount
				+ ";\nTotal: " + (resSize + instructionTokenTotal) + " of " + ctxSize + " context."
		};

	let summariseMsg = [];
	let messagesToSummariseTokenCount = 0;

	for (const msg of sceneSource)
	{
		const msgText = msg.content;
		messagesToSummariseTokenCount += await stContext.getTokenCountAsync(msgText);
		summariseMsg.push({ content: msgText, role: msg.role });
	}
	if (summariseMsg.length == 0)
		return { promptOk: false, promptText: "", promptError: "No messages to summarise. Are all messages in the selected range hidden or blank?" };

	remainingSize -= messagesToSummariseTokenCount;

	if (remainingSize < 0)
		return {
			promptOk: false,
			promptText: "",
			promptError: "Messages to summarise too big for context:\nReserved for reply: " + resSize
				+ ";\nStart Prompt: " + startPromptTokenCount
				+ ";\nMid Prompt: " + midPromptToekenCount
				+ ";\nEnd Prompt: " + endPromptTokenCount
				+ ";\nMessages to Summarise: " + messagesToSummariseTokenCount
				+ ";\nTotal: " + (resSize + instructionTokenTotal + messagesToSummariseTokenCount) + " of " + ctxSize + " context."
		};

	let historicalMsg = [];

	let historicContex = "";
	let histContextStart = 0;
	if (icsSettings.historicalContexDepth >= 0)
	{
		histContextStart = msgIndex - icsSettings.historicalContexDepth;
		if (histContextStart < 0)
			histContextStart = 0;
	}

	let histContextTokenCount = 0;
	for (let i = msgIndex - 1; i >= histContextStart; --i)
	{
		const msg = GetMessageByIndex(i, stContext);

		if (!msg.is_system)
		{
			let msgText = msg.mes.trim();
			const localDepth = sceneSource.length + numMsgAfterSummary + (msgIndex - 1 - i);
			if (icsInstance.regexEnabled && icsSettings.regexPreGenerate)
			{
				msgText = getRegexedString(msgText,
					msg.is_user ? regex_placement.USER_INPUT : regex_placement.AI_OUTPUT,
					{ isPrompt: true, isEdit: false, depth: localDepth });
			}

			if (msgText.length > 0)
			{
				const tokenCost = await stContext.getTokenCountAsync(msgText);
				if ((remainingSize - tokenCost) > 0)
				{
					histContextTokenCount += tokenCost;
					remainingSize -= tokenCost;
					historicContex = msgText + historicContex;
					historicalMsg.unshift({ content: msgText, role: msg.is_user ? "user" : "assistant" });
				}
				else
				{
					break;
				}
			}
		}
	}

	let summaryPromptMessages = [mainPromptMsg, ...historicalMsg, midPromptMsg, ...summariseMsg, endPromptMsg];

	if (!icsSettings.useMultiMessage)
	{
		const singleStr = summaryPromptMessages.map(msg => msg.content).join("\n");
		summaryPromptMessages = [{
			content: singleStr,
			role: "user" }]
	}

	return { promptOk: true, promptMsg: summaryPromptMessages, promptError: "" };
}

export async function StartGenerate(stContext, promptMsg, responseTokenLimit = 0)
{
	const icsInstance = GetICSInstance();
	let queryFuture = null;
	let isOk = true;
	let errText = "";
	let oldMaxTokens = 0;
	let abortCtrl = new AbortController();

	try
	{
		if (stContext.mainApi == "openai" && stContext.chatCompletionSettings.stream_openai)
		{
			if (responseTokenLimit > 0)
			{
				oldMaxTokens = stContext.chatCompletionSettings.openai_max_tokens;
				stContext.chatCompletionSettings.openai_max_tokens = responseTokenLimit;
			}

			// Type 'normal' because... no idea, I couldn't find documentation and 'quiet' disables streaming.
			queryFuture = sendOpenAIRequest("normal", promptMsg, null, {});
		}
		else if (stContext.mainApi == "textgenerationwebui" && stContext.textCompletionSettings.streaming)
		{
			const rawPrompt = createRawPrompt(promptMsg, stContext.mainApi, false, false, null, null);

			let promptParams = await getTextGenGenerationData(rawPrompt, (responseTokenLimit > 0) ? responseTokenLimit : amount_gen, false, false, null, "normal");
			queryFuture = generateTextGenWithStreaming(promptParams, abortCtrl.signal);
		}
		else
		{
			let promptParams = { prompt: promptMsg.map(msg => msg.content).join("\n") };
			if (responseTokenLimit > 0)
				promptParams.responseLength = responseTokenLimit;

			const useNewGenerate = (typeof stContext.generateRawData === "function");
			queryFuture = useNewGenerate ? stContext.generateRawData(promptParams) : stContext.generateRaw(promptParams);
		}
	}
	catch (e)
	{
		console.error("[ICS] Failed to get response from LLM.\n" + e);
		isOk = false;
	}

	return { generateQuery: queryFuture, isOk: isOk, errorText: errText, maxResponseTokens: oldMaxTokens, ac: abortCtrl };
}

export async function FinishGenerate(stContext, genStart)
{
	const useNewGenerate = (typeof stContext.generateRawData === "function");

	let responseText = "";
	let reasoningText = null;
	let response = null;
	let isOk = genStart.isOk;

	try
	{
		response = await genStart.generateQuery;
		if (typeof response === 'function') // Streaming Request
		{
			let latestData = {};
			for await (const chunk of response())
			{
				latestData = chunk;
			}
			responseText = latestData?.text ?? "";
			reasoningText = latestData?.state?.reasoning ?? null;
		}
		else
		{
			responseText = useNewGenerate ? stContext.extractMessageFromData(response) : response;
			reasoningText = useNewGenerate ? extractReasoningFromData(response) : null;
		}
	}
	catch (e)
	{
		console.error("[ICS] Failed to get response from LLM");
		responseText = "[Failed to get a response]\nThis can happen if Token limit is too low and reasoning uses up all of it.\nCheck console output for full error message.\nException:\n" + e;
		if (useNewGenerate)
			responseText += "\nRaw Response:\n" + SafeJsonStringify(response);
		isOk = false;
	}

	if (stContext.mainApi == "openai" && genStart.maxResponseTokens > 0)
	{
		stContext.chatCompletionSettings.openai_max_tokens = genStart.maxResponseTokens;
	}

	return { mainMsg: responseText, reasoning: reasoningText, isOk: isOk };
}
