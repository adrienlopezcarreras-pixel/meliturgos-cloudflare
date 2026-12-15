import { Connector } from './sdk.js';
export const definition = Object.freeze({
  "id": "google-contacts",
  "provider": "google",
  "auth_type": "OAUTH2",
  "probe": "https://people.googleapis.com/v1/people/me?personFields=names",
  "secret_references": [
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET"
  ],
  "capabilities": [
    "contacts.list",
    "contacts.search",
    "contacts.read"
  ],
  "oauth_connector_id": "google-contacts",
  "oauth_scopes": {
    "read": "https://www.googleapis.com/auth/contacts.readonly"
  }
});
// Runtime execution is registered through CapabilityBus and resolves owner OAuth tokens from the encrypted D1 vault.
export const createConnector = options => new Connector(definition,options);
