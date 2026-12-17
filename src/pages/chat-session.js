// Device identity is shared. The active conversation belongs to one tab.
// If storage is blocked, the page still has its own in-memory conversation.
export function melTabConversation(nextId) {
  const key = 'mel.tab.conversation';
  const valid = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value);
  let current;
  try { current = sessionStorage.getItem(key); } catch {}
  if (nextId === undefined && valid(current)) return { id:current, restored:true };
  if (nextId !== undefined && !valid(nextId)) throw Error('INVALID_CONVERSATION_ID');
  const id = nextId || crypto.randomUUID();
  try { sessionStorage.setItem(key, id); } catch {}
  return { id, restored:false };
}
export const CHAT_SESSION_SOURCE = melTabConversation.toString();
