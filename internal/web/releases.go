package web

import (
	"net/http"
	"strings"
)

// Release is one version's notes, in plain words for the people who use Lugger.
// Add the new version at the top with every release (CHANGELOG.md is the technical
// record; a test keeps the two lists of versions and dates in step). Everyone sees
// "New in vX" until they open What's new after an upgrade.
type Release struct {
	Version string   `json:"version"`
	Date    string   `json:"date"` // YYYY-MM-DD, or "Unreleased"
	Summary string   `json:"summary"`
	Added   []string `json:"added,omitempty"`
	Changed []string `json:"changed,omitempty"`
	Fixed   []string `json:"fixed,omitempty"`
}

// Releases are the release notes, newest first.
var Releases = []Release{
	{Version: "0.7.1", Date: "2026-12-23", Summary: "Small fixes after 0.7.0.",
		Fixed: []string{
			"After you opened a PDF, the sidebar, dialogs and buttons elsewhere in Lugger could look slightly off until you reloaded the page.",
			"On a share link's page, the Copy link button was smaller than Download.",
		},
	},
	{Version: "0.7.0", Date: "2026-12-23", Summary: "Send a file, clip, snippet or note to anyone with a link, and play audio and video or read PDFs right in Files.",
		Added: []string{
			"Share links: pick Share link… on a file, clip, snippet or note to get a link anyone can open, no account needed. It stays end-to-end encrypted: the key is part of the link, so the server still can't read it.",
			"Choose how long a link works (an hour up to 30 days), how many times it can be opened (once, a few times or no limit), and add a password if you like.",
			"Settings › Shared links shows every link you've made, how often it was opened and when it runs out. Copy it again, or cancel it so it stops working straight away.",
			"Audio and video files play in the preview (whatever your browser can play).",
			"PDFs open in the preview: scroll through the pages, find words, select and copy text, zoom in and out.",
		},
		Changed: []string{
			"A shared copy counts toward your storage until its link expires or is used up, then it's deleted.",
		},
	},
	{Version: "0.6.0", Date: "2026-12-22", Summary: "Find anything with one search, look inside files without downloading them, and take whole folders home as a ZIP.",
		Added: []string{
			"Search everything: press Ctrl+K (⌘K on a Mac) or the Search button at the top. It finds clips, snippets, notes, files and folders, and words inside your notes, snippets and text clips. Press Enter to copy a clip, open a snippet or note, look at a file or open a folder.",
			"The search box also runs commands: go to a section, start a new snippet or note, upload files, switch between light and dark, change the look, or lock Lugger.",
			"Look inside files: click a file's name to see pictures, text, code and Markdown right there, without downloading. The arrow keys go to the next and previous file in the folder.",
			"Download a whole folder as one ZIP from its menu. Selecting several files, or any folder, downloads them all as one ZIP, folders included. Chrome and Edge save it as it goes, so size doesn't matter.",
			"Task lists in Notes: write - [ ] for a box to tick. In Preview, ticking it ticks it in the note.",
			"What's new (this page), with a New marker after each upgrade. Press ? for every keyboard shortcut.",
		},
		Fixed: []string{
			"On the Clipboard, text you typed while the one before was still sending could disappear.",
			"A file you had just uploaded couldn't be downloaded again until you reloaded the page, if the original on your computer had changed in the meantime.",
			"Admins: choosing Custom for someone's allowance in Settings › Storage started from a wrong, negative size.",
		},
	},
	{Version: "0.5.1", Date: "2026-12-17", Summary: "Files opens at the top level when you come back to it.",
		Changed: []string{
			"Going to another section and back to Files opens the top level again, with search and selection cleared. Reloading the page still keeps you in the folder you had open.",
		},
	},
	{Version: "0.5.0", Date: "2026-12-14", Summary: "Select many files at once: download, move, rename or delete them together.",
		Added: []string{
			"A checkbox on every file and folder, and Select all. Shift-click selects a range; Ctrl-click (⌘-click) a row adds or removes it; Esc clears.",
			"With anything selected, a bar shows how many and how big, with Download, Move to…, Rename and Delete. Delete says exactly what goes, including files inside folders. Dragging a selected row moves everything selected.",
			"Rename a file from the new ⋯ menu on its row. The new name is encrypted on your computer like before.",
		},
		Changed: []string{
			"On phones, Move is in the ⋯ menu so the checkboxes fit.",
		},
	},
	{Version: "0.4.0", Date: "2026-12-11", Summary: "Folders in Files.",
		Added: []string{
			"Make folders, open them, and go back up with the path at the top. Rename, move (or drag a file or folder onto a folder or the path) and delete them; deleting tells you how many files go with it.",
			"Uploads go into the folder you have open. Search looks in every folder and shows where each match is. Changes show up on your other computers right away.",
			"Folder names are encrypted on your computer, like file names.",
			"The lugger command line can make, list, move, rename and delete folders, and upload into one.",
		},
		Changed: []string{
			"Files is sorted by name, folders first. On phones the size sits under the name so every button fits.",
		},
	},
	{Version: "0.3.1", Date: "2026-12-08", Summary: "Share to Lugger from any Android app.",
		Added: []string{
			"On Android, share text or a link from any app to Lugger and it lands on your clipboard, encrypted on the phone.",
			"A nicer install prompt on Android with pictures of the app, and an icon that follows your phone's theme.",
		},
		Fixed: []string{
			"The keyboard no longer covers the tab bar or the text box on Android.",
		},
	},
	{Version: "0.3.0", Date: "2026-12-08", Summary: "Install Lugger as an app on your phone or computer.",
		Added: []string{
			"Install it: on iPhone and iPad, Share › Add to Home Screen; in Chrome and Edge, the install button in the address bar. It opens full screen with its own icon.",
			"A phone layout: tabs at the bottom, room for the notch, bigger buttons, and text boxes that don't make the iPhone zoom in.",
			"Clipboard has a Paste button that sends what's on your device's clipboard with one tap, since phones have no Ctrl+V.",
		},
		Fixed: []string{
			"iPhones and iPads were named \"Mac\" as the device something came from.",
		},
	},
	{Version: "0.2.1", Date: "2026-12-08", Summary: "Lugger can be downloaded from GitHub.",
		Added: []string{
			"The lugger program for Linux, macOS and Windows, and a ready-made image, are published with each release.",
		},
	},
	{Version: "0.2.0", Date: "2026-12-08", Summary: "Ferry is now Lugger. Profiles, API tokens and a command line, and storage limits admins can change.",
		Added: []string{
			"Your name and picture in the corner, and your look follows you to every computer you sign in on.",
			"API tokens (Settings › API tokens) let scripts and the lugger command line send and read things, still encrypted end to end. Create, change, replace or cancel them any time.",
			"Files shows how much room you're using, and says straight away when a file won't fit.",
			"Admins: Settings › Storage sets the largest file, how much each person can store, and how long clipboard items are kept, without a restart.",
		},
		Changed: []string{
			"The new name is Lugger. Everything you had carries over: your data, remembered computers and settings.",
		},
	},
	{Version: "0.1.0", Date: "2026-12-08", Summary: "The first version: clipboard, code, notes and files between your computers, encrypted end to end.",
		Added: []string{
			"Clipboard: paste text or a screenshot and it shows up on every computer you're signed in on, ready to copy.",
			"Code: the editor from VS Code, with the language worked out for you, syntax errors flagged, and tools to convert and format.",
			"Notes: a notepad with Markdown preview. Files: send files up to 10 GB.",
			"Five looks, light or dark, and seven accent colours.",
			"Everything is encrypted in your browser before it's sent. The server never sees your passphrase or your data.",
		},
	},
}

// releases serves the notes and the version this server runs.
func (s *Server) releases(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"running":  strings.TrimPrefix(s.Version, "v"),
		"releases": Releases,
	})
}

// latestNotes is the newest version with release notes ("" if none).
func latestNotes() string {
	if len(Releases) == 0 {
		return ""
	}
	return Releases[0].Version
}
