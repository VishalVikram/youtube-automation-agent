# Second Brain

This folder is JARVIS's **Second Brain** — a knowledge base of your own local
notes and files. Anything you drop in here (Markdown, text, JSON, code) is
indexed and becomes searchable by the assistant.

## How it works

On startup, JARVIS walks this directory (plus any paths in the
`JARVIS_KNOWLEDGE_DIR` environment variable) and builds an in-memory keyword
index. Ask JARVIS a question and it grounds its answer in these documents.

## Adding your own knowledge

- Drop `.md`, `.txt`, `.json`, `.csv`, or source files into this folder.
- Point at existing folders elsewhere with `JARVIS_KNOWLEDGE_DIR`
  (use your OS path separator to list multiple, e.g. `dir1:dir2` on Unix).
- Re-index at any time via the API (`POST /jarvis/reindex`) or by restarting.

## Privacy

The Second Brain never leaves your machine. Files are read locally and indexed
in memory. Only the specific snippets JARVIS retrieves are sent to whichever AI
"brain" is active — and only when you have an AI provider configured.
