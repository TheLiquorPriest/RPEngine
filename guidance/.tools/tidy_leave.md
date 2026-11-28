---
description: tidy_leave as the model is told it - what the tool does, and what each of its arguments is.
doing: leaving a Tidy up finding as it is, or bringing it back
arguments:
  key: "The finding's key, as tidy_read gives it."
  left: "true (the default) leaves it as it is; false brings it back."
---
Does Tidy up's Leave it, or brings a finding back: the finding's key is put in the chat's `things.tidyLeft` (newest last, the oldest gone past `things.maxTidyLeft`), or taken out; the answer is Tidy up's run as it then stands. Nothing of the chat's things is changed. Make it on the user's word.
