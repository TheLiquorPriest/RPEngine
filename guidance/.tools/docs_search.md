---
description: docs_search as the model is told it - what the tool does, and what each of its arguments is.
doing: searching the docs
arguments:
  query: "The words to look for: two letters or more each; words such as \"the\" or \"how\" count for nothing, and plurals, -ing and -ed are taken off, so \"bills\" and \"billed\" are one word."
  source: "Only the documents of this source: rpe (RPE's own), lumiverse-user (Lumiverse's user guides) or lumiverse-developer (its developer docs); every source searched when left out."
  limit: "At most this many sections; the setting `docs.searchHits` is the most that is given."
---
Looks for words in RPE's own documents and, where the user has set Lumiverse's folder (`docs.lumiverseFolder`), in Lumiverse's user guides and developer docs, all read from files on this machine. The documents are split at their headings, long sections into parts, and the sections are ranked by BM25: a heading's words count three times the words of the text, and the sections that hold the rarer words of the query come first. Each hit names its document and its heading, the lines of the document it is, its score and its first line; docs_read reads the section by that document and heading. Nothing is changed and nothing is fetched.
