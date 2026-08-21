console.log("[ICS] Bootstrap loaded");

const indexUrl = new URL("./index.js", import.meta.url).href;

console.log("[ICS] Bootstrap importing index.js", indexUrl);

import(indexUrl)
	.then(() =>
	{
		console.log("[ICS] Bootstrap import complete");
	})
	.catch(error =>
	{
		console.error("[ICS] Bootstrap import failed:", error);
		globalThis.toastr?.error?.("[ICS] Failed to load. See the browser console for details.");
	});
