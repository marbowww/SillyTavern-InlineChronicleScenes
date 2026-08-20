// Node smoke-test for the P0 Scene source builder + fingerprint contract.
// Run: node scene-source.test.mjs
// Requires Node >= 18 (Web Crypto available as global crypto).

import {
	BuildSceneSource,
	PrepareMessage,
	SourceToFingerprintPayload,
	ValidateRange,
	IsPreparedGhosted,
	kGhostMarkerKey,
} from "./scene-source.js";
import {
	ComputeFingerprint,
	BuildFingerprintPayload,
	IsFingerprintMatch,
} from "./fingerprint.js";

let failures = 0;
function check(name, condition, detail = "")
{
	if (!condition)
	{
		failures++;
		console.error(`FAIL: ${name}${detail ? " :: " + detail : ""}`);
	}
	else
	{
		console.log(`ok:   ${name}`);
	}
}

// ---------------------------------------------------------------------------
// Fixtures: a chat array with a user message, an assistant message, a ghosted
// user message (extra.sc_ghosted === true), and a hidden/system message.
// ---------------------------------------------------------------------------

function makeChat()
{
	return [
		{ is_user: true,  name: "  Alice  ", mes: "  Hello, world.  ", extra: {} },
		{ is_user: false, name: "Bob",      mes: "Hi there!",       extra: {} },
		{ is_user: true,  name: "Alice",    mes: "  Ghosted line.  ", extra: { sc_ghosted: true }, is_hidden: true, is_system: true },
		{ is_user: false, name: "Narrator", mes: "(scene change)",  extra: { sc_ghosted: true }, is_hidden: true, is_system: false },
	];
}

// 1. Ghosted messages ARE included in the prepared source.
{
	const chat = makeChat();
	const src = BuildSceneSource(chat, 0, 3);
	check("range ok", src.ok, JSON.stringify(src));
	check("ghost included in source", src.ok && src.messages.length === 4, `length=${src.ok ? src.messages.length : "n/a"}`);
	check("ghosted message present", src.ok && src.messages.some(m => m.content === "Ghosted line."));
	check("ghosted message flagged", src.ok && IsPreparedGhosted(src.messages[2]) === true);
	check("hidden/system ghost still included", src.ok && src.messages.length === 4);
}

// 2. No mutation of chat or message objects.
{
	const chat = makeChat();
	const snapshot = JSON.stringify(chat);
	BuildSceneSource(chat, 0, 3);
	check("chat not mutated", JSON.stringify(chat) === snapshot);
	check("mes not mutated", chat[0].mes === "  Hello, world.  ");
}

// 3. Same range -> same fingerprint; visibility-flag-only change -> same fingerprint.
{
	const chat = makeChat();
	const src1 = BuildSceneSource(chat, 0, 3);
	const fp1 = await ComputeFingerprint(src1.messages);

	// Toggle visibility flags and ghost markers WITHOUT changing text/role/name/order.
	const chat2 = makeChat();
	chat2[0].extra.sc_ghosted = true;
	chat2[0].is_hidden = true;
	chat2[1].is_system = true;
	chat2[1].is_hidden = true;
	chat2[2].extra.sc_ghosted = false; // un-ghost a message (flag only)
	delete chat2[3].extra.sc_ghosted;
	const src2 = BuildSceneSource(chat2, 0, 3);
	const fp2 = await ComputeFingerprint(src2.messages);

	check("identical range -> identical fingerprint", IsFingerprintMatch(fp1, fp2), `${fp1} vs ${fp2}`);
	check("visibility/ghost flags do not change fingerprint", fp1 === fp2);
}

// 4. Text/role/name/order changes DO change the fingerprint.
{
	const chat = makeChat();
	const srcBase = BuildSceneSource(chat, 0, 3);
	const fpBase = await ComputeFingerprint(srcBase.messages);

	{
		const chatT = makeChat();
		chatT[1].mes = "Hi there! (edited)";
		const fpT = await ComputeFingerprint(BuildSceneSource(chatT, 0, 3).messages);
		check("text change changes fingerprint", fpT !== fpBase);
	}
	{
		const chatR = makeChat();
		chatR[1].is_user = true;
		const fpR = await ComputeFingerprint(BuildSceneSource(chatR, 0, 3).messages);
		check("role change changes fingerprint", fpR !== fpBase);
	}
	{
		const chatN = makeChat();
		chatN[1].name = "Robert";
		const fpN = await ComputeFingerprint(BuildSceneSource(chatN, 0, 3).messages);
		check("name change changes fingerprint", fpN !== fpBase);
	}
	{
		const chatO = makeChat();
		const m = chatO.splice(1, 1);
		chatO.splice(0, 0, m[0]); // move Bob to front
		const fpO = await ComputeFingerprint(BuildSceneSource(chatO, 0, 3).messages);
		check("order change changes fingerprint", fpO !== fpBase);
	}
	{
		const chatB = makeChat();
		const fpB = await ComputeFingerprint(BuildSceneSource(chatB, 0, 2).messages);
		check("boundary change changes fingerprint", fpB !== fpBase);
	}
}

// 5. Trim normalization: leading/trailing whitespace change does NOT change fingerprint.
{
	const chatA = makeChat();
	const chatB = makeChat();
	chatB[1].mes = "   Hi there!   ";
	const fpA = await ComputeFingerprint(BuildSceneSource(chatA, 0, 3).messages);
	const fpB = await ComputeFingerprint(BuildSceneSource(chatB, 0, 3).messages);
	check("whitespace-only change does not change fingerprint", fpA === fpB);
}

// 6. Payload does NOT contain visibility flags / ghost markers.
{
	const src = BuildSceneSource(makeChat(), 0, 3);
	const payloadStr = BuildFingerprintPayload(src.messages);
	check("payload excludes sc_ghosted", !payloadStr.includes("sc_ghosted"));
	check("payload excludes is_hidden", !payloadStr.includes("is_hidden"));
	check("payload excludes is_system", !payloadStr.includes("is_system"));
	check("payload excludes extra", !payloadStr.includes("extra"));
	check("payload excludes depth", !payloadStr.includes("depth"));
}

// 7. SourceToFingerprintPayload matches raw NormalizeMessages contract.
{
	const chat = makeChat();
	const src = BuildSceneSource(chat, 0, 3);
	const payload = SourceToFingerprintPayload(src.messages);
	check("payload records have role", payload.every(m => m.role === "user" || m.role === "assistant"));
	check("payload records have trimmed mes", payload[0].mes === "Hello, world.");
	check("payload records have trimmed name", payload[0].name === "Alice");
	check("payload length equals source length", payload.length === src.messages.length);
}

// 8. Range validation.
{
	check("ValidateRange rejects negative start", ValidateRange(-1, 2, 5).ok === false);
	check("ValidateRange rejects end >= length", ValidateRange(0, 5, 5).ok === false);
	check("ValidateRange rejects end < start", ValidateRange(3, 2, 5).ok === false);
	check("ValidateRange accepts valid range", ValidateRange(0, 3, 4).ok === true);
	check("BuildSceneSource rejects bad range", BuildSceneSource(makeChat(), 0, 99).ok === false);
	check("BuildSceneSource rejects non-array", BuildSceneSource(null, 0, 1).ok === false);
}

// 9. PrepareMessage never mutates and returns plain records.
{
	const chat = makeChat();
	const prepared = PrepareMessage(chat[0]);
	check("PrepareMessage returns new object", prepared !== chat[0]);
	check("PrepareMessage trims content", prepared.content === "Hello, world.");
	check("PrepareMessage keeps role user", prepared.role === "user");
	check("PrepareMessage trims name", prepared.name === "Alice");
	check("PrepareMessage flags ghost false", prepared.isGhosted === false);
}

// 10. Hash format.
{
	const chat = makeChat();
	const fp = await ComputeFingerprint(BuildSceneSource(chat, 0, 3).messages);
	check("fingerprint format sha256:64hex", /^sha256:[0-9a-f]{64}$/.test(fp), fp);
	check("IsFingerprintMatch true on equal", IsFingerprintMatch(fp, fp) === true);
	check("IsFingerprintMatch false on empty", IsFingerprintMatch("", fp) === false);
}

// ---------------------------------------------------------------------------
console.log(failures === 0 ? "\nALL INVARIANTS OK" : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
