# @okr/instruments-mindmap-data-access

`MindmapService`, the Firestore gateway of the `mindmaps` collection. Details (`updateDetails`) and topics (`saveNodes`)
are written separately, so that a changed title never overwrites the topics.
