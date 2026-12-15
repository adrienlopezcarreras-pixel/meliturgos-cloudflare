import { Connector } from './sdk.js';
export const definition = Object.freeze({
  "id": "google-tasks",
  "provider": "google",
  "auth_type": "OAUTH2",
  "probe": "https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=1",
  "secret_references": [
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET"
  ],
  "capabilities": [
    "tasks.tasklists.read",
    "tasks.tasks.read",
    "tasks.tasks.create",
    "tasks.tasks.update",
    "tasks.tasks.delete"
  ],
  "oauth_connector_id": "google-tasks",
  "oauth_scopes": {
    "read": "https://www.googleapis.com/auth/tasks.readonly",
    "write": "https://www.googleapis.com/auth/tasks"
  }
});
// Runtime execution is registered through CapabilityBus. Mutations require exact owner approval.
export const createConnector = options => new Connector(definition,options);
