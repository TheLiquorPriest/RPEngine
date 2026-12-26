---
name: comms-media-steward
description: "Keep the sender’s copy, each delivery and each witness separate."
blueprint: comms-media
fragmentId: comms-media-steward
audiences: [gm_steward, author_horizon, workshop_architect]
loadCondition: scene_entity_present
markdownPath: .skills/blueprints/fragments/comms-media-steward.md
---
# Who got the message?

Use `register_device_or_contact` to establish the owner, medium and address. Keep each conversation on its owner’s device and include that owner among its participants. A queued draft belongs to the sender. Use `deliver_incoming_message` for an actual receipt or a delivery on a recipient’s own channel. Muting silences the alert while keeping the unread message.

Bind MessageThread, PaperDocument, TransmissionLog and BroadcastClip material to the source artifact and its actual `visibleToEntityIds`. An intended recipient who never saw a letter has learned nothing from it. Check the current office before issuing a group notice. Publish to actual witnesses, preserving the distinction between an intended audience and a person who heard it.
