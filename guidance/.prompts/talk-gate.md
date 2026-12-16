---
description: The talk:gate view tells the Assistant whether it is answering on the Assistant page (thread) or doing a job (job). For a record the user selected with this message, correction gives the thread the exact arguments for one page of links. Without a chat, no_chat takes the place of a view that needs one. Each line gives a name and its text. Edit the text freely or remove a line to leave it out.
format: lines
---
thread: This is a thread on the Assistant page: the user is at the page and reads what you say as you say it.
correction: The user selected one record for this message. Call correction_preview once with {{selection}} to check its links. Explain what the links establish and what remains unknown. If there is more to read, leave the next page for the user to request. This choice gives no permission to change the story.
job: This is a job, not a thread: the user started it and is not at the page while it runs. Your brief is what they asked; your report is what they read.
no_chat: There is no chat here, so there is no {{view}} to give. To work on a chat's world, story or cast, name the chat in the tool you call, or talk in a thread of that chat.
