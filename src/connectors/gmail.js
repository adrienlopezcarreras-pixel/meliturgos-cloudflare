import { Connector } from './sdk.js';
export const definition = Object.freeze({
  "id": "gmail",
  "provider": "google",
  "auth_type": "OAUTH2",
  "probe": "https://gmail.googleapis.com/gmail/v1/users/me/profile",
  "secret_references": [
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET"
  ],
  "capabilities": [
    "gmail.messages.search",
    "gmail.messages.read",
    "gmail.drafts.create",
    "gmail.messages.send"
  ],
  "oauth_connector_id": "gmail",
  "oauth_scopes": {
    "read": "https://www.googleapis.com/auth/gmail.readonly",
    "draft": "https://www.googleapis.com/auth/gmail.compose",
    "send": "https://www.googleapis.com/auth/gmail.send"
  }
});
// Runtime execution is registered through CapabilityBus. Mutations require exact owner approval.
export const createConnector = options => new Connector(definition,options);
