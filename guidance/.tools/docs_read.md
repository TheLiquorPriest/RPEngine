---
description: docs_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a doc
arguments:
  doc: "The document, by its name as docs_search or this tool's list gives it, such as `rpe/USER-GUIDE.md` or `harness/files.md`; the end of a name does where only one document ends so. Left out, the documents there are are listed."
  heading: "The section to read: its heading, or the whole trail of headings as docs_search gives it (`Storage › Backups`). Where more than one heading of the document has these words, the first is read. Left out, the whole document is read."
  line: "The line to start at, counted from 1 in what is read (the section, or the document); 1 when left out."
  lines: "How many lines to read; the setting `docs.readLines` is the most that is given, and the answer says where to read on."
---
Reads a document, or one section of it with the sections under it, a page at a time, from the files on this machine. The answer says which lines it gives, how many there are, and the `line` to read on from where a page stops. A heading the document does not have is answered with the headings that come nearest. With no document named, it lists the documents there are, by source. Nothing is changed and nothing is fetched.
