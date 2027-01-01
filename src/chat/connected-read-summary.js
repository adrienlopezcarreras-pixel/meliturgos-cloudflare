// Only a checked size and a fixed label may enter the conversation archive.
// The underlying records belong to the authenticated response for this turn.
export const CONNECTED_READ_PAGES = {
  'gmail.messages.search': ['messages', 'Gmail'],
  'outlook.messages.search': ['messages', 'Outlook'],
  'calendar.events.read': ['events', 'Agenda'],
  'contacts.list': ['contacts', 'Contacts'],
  'contacts.search': ['contacts', 'Contacts'],
  'drive.files.list': ['files', 'Google Drive'],
  'drive.files.search': ['files', 'Google Drive'],
  'onedrive.files.list': ['files', 'OneDrive'],
  'onedrive.files.search': ['files', 'OneDrive'],
  'tasks.tasklists.read': ['tasklists', 'Google Tasks'],
  'tasks.tasks.read': ['tasks', 'Google Tasks'],
};

const nouns = {
  messages: ['message', 'messages'], events: ['événement', 'événements'],
  contacts: ['contact', 'contacts'], files: ['fichier', 'fichiers'],
  tasks: ['tâche', 'tâches'], tasklists: ['liste de tâches', 'listes de tâches'],
};

export function describeReadPage(row) {
  if (row?.status !== 'SUCCEEDED' || row.status_only || !Object.hasOwn(CONNECTED_READ_PAGES, row.capability)) return '';
  const [key, service] = CONNECTED_READ_PAGES[row.capability];
  const result = row.result;
  const items = result?.[key];
  if (!Array.isArray(items) || items.length !== result.count || result.ok === false ||
      items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) return '';
  if (row.capability === 'gmail.messages.search' && Number.isInteger(result.rendered)
      && result.rendered >= 0 && result.rendered < items.length) {
    return service + ' · Lecture partielle (' + result.rendered + '/' + items.length + ' objets disponibles sur cette page).';
  }
  const partial = result.has_more === true || result.incomplete_search === true || result.content_truncated === true;
  const [one, many] = nouns[key];
  const none = key === 'tasks' || key === 'tasklists' ? 'Aucune ' : 'Aucun ';
  const quantity = items.length === 0 && !partial ? none + one + ' pour cette demande'
    : items.length + ' ' + (items.length === 1 ? one : many) + (partial ? ' sur cette page' : '');
  return service + ' · ' + quantity + '.';
}
