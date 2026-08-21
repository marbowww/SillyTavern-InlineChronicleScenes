# Inline Chronicle Scenes — a SillyTavern Extension

## AI Disclaimer
The code for this extension was AI-generated, then manually edited and refactored so the final result is around 60% AI.<br>
I'm a C++ programmer, and this is my first time touching JavaScript, hence the vibecoding.<br>

## What does it do?
Inline Chronicle Scenes turns a selected, completed range of chat messages into a canonical **Scene** — a narrative record of what happened and what it changed.<br>
The Scene is stored as an entry in the chat's **Lorebook** (World Info). The chat history itself is **never modified**: no messages are removed, replaced, or hidden.<br>

## Usage
#### Creating a Scene
Select a **Start** and an **End** message using the two Message Action buttons.<br>
![Message buttons](images/usage1.png)<br>
![Message buttons - start selected](images/usage2.png)<br>
Then the options for **Create Scene** and **Clear Range** will appear.<br>
![Message buttons - start and end selected](images/usage3.png)<br>
Click the **Create Scene** button and wait for the AI to finish generating. The Scene is written to a Lorebook entry; the selected messages stay in the chat untouched.<br>

#### Re-running on the same range
If you create a Scene for a range that already has one (same messages, same content), Chronicle asks what to do:<br>
* **Overwrite** — replace the existing Scene entry with a new generation.
* **Create New Entry** — keep the old entry and write a separate one.
* **Cancel** — do nothing.

#### Slash Commands
`/ics-create-scene x y` creates a Scene from the specified range.<br>
Usage: `x` and `y` are start and stop message indices (inclusive, at least 2 messages).<br>
##### Examples:
* `/ics-create-scene 1 10` - create a Scene from messages 1 through 10 inclusive.

## Extension Events
Inline Chronicle Scenes emits several events through SillyTavern's event system so other extensions or scripts can react to the workflow.

- `ICS_StartMsgSelected` - emitted when the range start message is selected. Payload: `{ msgIndex }`
- `ICS_EndMsgSelected` - emitted when the range end message is selected. Payload: `{ msgIndex }`
- `ICS_SelectionCleared` - emitted when the current selection is cleared. Payload: `{}`
- `ICS_SceneCreated` - emitted after a Scene is committed to a Lorebook entry. Payload: `{ lorebookName, entryUid, start, end, fingerprint }`

## How does it work?
When a range is selected, the extension prepares a Scene source from the selected messages (including ghosted messages) and computes a fingerprint of the source.<br>
The target is always the **Chat Lorebook** — the Lorebook bound to the current chat. If none is bound, the operation stops with an error.<br>
A Scene prompt is generated from the selected messages, optionally with earlier messages as historical context (the entire history if the setting is `-1`), wrapped with Start/End markers as defined in the settings.<br>
A mid-prompt and end-prompt are appended (also defined in the settings).<br>
The prompt is sent to the LLM using the current connection profile or a specific profile if the option is enabled.<br>
Before generation, a disabled draft entry is created in the Chat Lorebook. Once generation succeeds, the entry is filled with the Scene text and enabled. If generation fails, the draft stays disabled for inspection.<br>
The link between the chat range and the Lorebook entry (lorebook name, entry UID, range, fingerprint) is stored in the chat metadata.<br>
The chat history is never modified.<br>

## Settings
Settings in the Extension settings menu:
| Setting | Meaning |
| :--- | :--- |
| Setting Presets | Saved setting presets for the extension  |
| Scene Prompt Start | Prompt text inserted at the start of the Scene generation prompt |
| Historical Context Size | Number of earlier messages to include in the Scene generation prompt. -1 for auto (it will try to fit as many as it can to fill the allowed context window. 0 for none) |
| Historical Context Start Marker | Marker that indicates the start of the historical context |
| Historical Context End Marker | Marker that indicates the end of the historical context |
| Scene Prompt Middle | Prompt text inserted after the historical context, but before the messages to be turned into a Scene |
| Content Start Marker | Marker that indicates the start of the selected messages |
| Content End Marker | Marker that indicates the end of the selected messages |
| Scene Prompt End | Prompt text inserted after the selected messages |
| Response Token Limit | Maximum Scene length allowed in tokens, 0 to use value set in the preset |
| Use specified Connection Profile | Use the connection profile selected in the dropdown for generating Scenes |
| Use specified API Preset | Use the API Preset selected in the dropdown for generating Scenes |
| Enable Regex when generating Scenes | Run Regex on the prompt during Scene generation |
| Enable Regex on final Scene | Run Regex on the Scene after it has been generated |
| Enable Multi Message Prompt | Uses multiple messages for the Scene generation prompt. Otherwise all prompt text is merged into one user message. |

## FAQ

_**Can I edit a Scene?**_<br>
Yes. Scenes are regular Lorebook entries — edit them in the World Info editor. Re-running Chronicle on the same range will offer to overwrite your edits or create a new entry.

_**What happens during chat exports?**_<br>
Nothing changes — the chat is never modified. Scenes live in the Chat Lorebook and are exported with it.

_**What if no Chat Lorebook is bound?**_<br>
Chronicle requires a Chat Lorebook and stops with an error if the current chat has none. It never falls back to Character Lorebooks or other books.

_**Is it compatible with extension X?**_<br>
Chronicle never touches chat history, so summarise/memory extensions that modify the chat can coexist with it. Scenes are delivered to the model through the standard World Info mechanism.

_**Can I select a specific Connection Profile/Chat Completion Preset for Scene generation?**_<br>
Yes.<br>
⚠ Warning: Any unsaved changes to `Connection Profile` or `API Presets` or `AI Reponse Template` will be lost during profile change.

_**Has anyone actually asked these questions?**_<br>
Yes, the Connection Profile one.

## Known Incompatibilities

_**Chat Style - Document**_<br>
This specific style hides the Message Actions buttons from older messages, which also removes the buttons added by this extension. Bubbles and Flat styles do work.<br>

## Changelog

#### v1.0.0
First Chronicle release. Select a message range and create a canonical Scene stored in the Chat Lorebook. Chat history is never modified. Re-running on the same source offers Overwrite / Create New Entry / Cancel.

#### Inline Summary heritage (up to v1.2.2)
This extension is a fork of Inline Summary. The inline summary mechanics (replacing chat messages with summary messages, storing and restoring originals) have been removed; see the project repository history for the legacy changelog.

#### v1.2.1
Added an option to use multiple messages as the summary prompt. This should make the prompt respect the "Character Names Behavior" setting.

#### v1.2.0
Fixed original message data being duplicated in the saved chat files leading to file size bloat. A recovery step will run when loading old chats to remove duplicates and move data where it won't get duplicated (can be disabled in options).<br>
Added some error checking to improve rare but critical scenarios where SillyTavern might fail saving chat.

#### v1.1.9
Streaming support for Text Completion API. It uses the setting from the preset and will allow larger reply sizes for certain LLM providers.

### Previous Changes
See `changelog.md`
