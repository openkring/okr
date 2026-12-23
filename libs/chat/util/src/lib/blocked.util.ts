/** Messages without those of blocked senders (App Store 1.2): already loaded history is filtered here. */
export function withoutBlocked<T extends { sender: string }>(messages: T[], blocked: ReadonlySet<string> | undefined): T[] {
  return blocked?.size ? messages.filter((m) => !blocked.has(m.sender)) : messages;
}

/** Rooms whose preview does not show the text of a blocked sender. */
export function withoutBlockedPreviews<T extends { lastMessage?: { sender: string } }>(rooms: T[], blocked: ReadonlySet<string> | undefined): T[] {
  return blocked?.size
    ? rooms.map((r) => (r.lastMessage && blocked.has(r.lastMessage.sender) ? { ...r, lastMessage: undefined } : r))
    : rooms;
}
