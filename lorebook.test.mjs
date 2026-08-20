// Node smoke-test for pure parts of the Lorebook adapter.
// Run: node lorebook.test.mjs
// Functions that depend on SillyTavern world-info.js imports
// (loadTargetLorebook, createDraftEntry, commitSceneEntry) are NOT
// exercised here; they are validated via node --check and the manual
// SillyTavern smoke test.

import {
	getChronicleMetadata,
	isChronicleEntry,
	findChronicleEntry,
	computeNextSceneNumber,
	decideSceneAction,
	kChronicleMarker,
	kChronicleErrorCodes,
} from "./lorebook-meta.js";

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

// 1. getChronicleMetadata
{
	check("returns [] when no metadata", getChronicleMetadata({}).length === 0);
	check("returns [] when chatMetadata missing", getChronicleMetadata(null).length === 0);
	check("returns [] when scenes missing", getChronicleMetadata({ chatMetadata: {} }).length === 0);
	check("returns [] when scenes not array", getChronicleMetadata({ chatMetadata: { InlineChronicleScenes: { scenes: "x" } } }).length === 0);
	check("returns scenes array", getChronicleMetadata({ chatMetadata: { InlineChronicleScenes: { scenes: [{ a: 1 }] } } }).length === 1);
}

// 2. isChronicleEntry
{
	const owned = { [kChronicleMarker]: { version: 1 } };
	check("owned entry recognized", isChronicleEntry(owned) === true);
	check("ordinary entry rejected", isChronicleEntry({ comment: "x" }) === false);
	check("null rejected", isChronicleEntry(null) === false);
	check("wrong version rejected", isChronicleEntry({ [kChronicleMarker]: { version: 2 } }) === false);
	check("marker without version rejected", isChronicleEntry({ [kChronicleMarker]: {} }) === false);
}

// 3. findChronicleEntry
{
	const lorebookData = {
		entries: {
			1: { comment: "Scene 1: Hello", [kChronicleMarker]: { version: 1 } },
			2: { comment: "ordinary" },
			3: { comment: "Scene 2: World", [kChronicleMarker]: { version: 1 } },
		},
	};
	check("finds owned by uid", findChronicleEntry(lorebookData, 1)?.comment === "Scene 1: Hello");
	check("returns null for ordinary uid", findChronicleEntry(lorebookData, 2) === null);
	check("returns null for missing uid", findChronicleEntry(lorebookData, 999) === null);
	check("returns null for null uid", findChronicleEntry(lorebookData, null) === null);
	check("returns null for undefined uid", findChronicleEntry(lorebookData, undefined) === null);
	check("returns null for bad data", findChronicleEntry(null, 1) === null);
}

// 4. computeNextSceneNumber
{
	const data = {
		entries: {
			1: { [kChronicleMarker]: { version: 1, sceneNumber: 1 } },
			2: { comment: "ordinary" },
			3: { [kChronicleMarker]: { version: 1, sceneNumber: 3 } },
		},
	};
	check("next number is max+1", computeNextSceneNumber(data) === 4);
	check("empty entries -> 1", computeNextSceneNumber({ entries: {} }) === 1);
	check("no entries -> 1", computeNextSceneNumber({}) === 1);
	check("null data -> 1", computeNextSceneNumber(null) === 1);
	check("ignores ordinary entries", computeNextSceneNumber({ entries: { 1: { comment: "x" } } }) === 1);
}

// 5. decideSceneAction (repeat-run decision table)
{
	const ownedEntry = { uid: 10, [kChronicleMarker]: { version: 1, sceneNumber: 1 } };
	const ordinaryEntry = { uid: 20, comment: "ordinary" };
	const lorebookData = { entries: { 10: ownedEntry, 20: ordinaryEntry } };

	// Exact owned match, no confirmation -> await_confirmation.
	check(
		"exact owned match without confirmation -> await_confirmation",
		decideSceneAction({ lorebookData, existingRecord: { entryUid: 10 }, confirmOverwrite: false }).action === "await_confirmation"
	);

	// Exact owned match with confirmation -> overwrite + entry.
	const overwrite = decideSceneAction({ lorebookData, existingRecord: { entryUid: 10 }, confirmOverwrite: true });
	check("exact owned match with confirmation -> overwrite", overwrite.action === "overwrite");
	check("overwrite returns owned entry", overwrite.entry === ownedEntry);

	// No existing record -> create.
	check(
		"no existing record -> create",
		decideSceneAction({ lorebookData, existingRecord: null, confirmOverwrite: false }).action === "create"
	);

	// Existing record whose UID resolves to ordinary Entry -> error, no write.
	const foreign = decideSceneAction({ lorebookData, existingRecord: { entryUid: 20 }, confirmOverwrite: true });
	check("ordinary Entry -> error", foreign.action === "error");
	check("ordinary Entry error code", foreign.code === kChronicleErrorCodes.ENTRY_NOT_OWNED);

	// Existing record with missing UID -> create (stale reference).
	check(
		"stale UID -> create",
		decideSceneAction({ lorebookData, existingRecord: { entryUid: 999 }, confirmOverwrite: true }).action === "create"
	);

	// Existing record with null UID -> create.
	check(
		"null UID -> create",
		decideSceneAction({ lorebookData, existingRecord: { entryUid: null }, confirmOverwrite: true }).action === "create"
	);
}

// ---------------------------------------------------------------------------
console.log(failures === 0 ? "\nALL INVARIANTS OK" : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
