import { Connector } from './sdk.js';
export const definition = Object.freeze({
  "id": "outlook",
  "provider": "microsoft",
  "auth_type": "OAUTH2",
  "probe": "https://graph.microsoft.com/v1.0/me",
  "secret_references": [
    "MICROSOFT_OAUTH_CLIENT_ID",
    "MICROSOFT_OAUTH_CLIENT_SECRET"
  ],
  "capabilities": [
    "outlook.messages.search",
    "outlook.messages.read",
    "outlook.messages.send",
    "outlook.messages.move"
  ],
  "oauth_connector_id": "microsoft-mail"
});
// Runtime execution is registered through CapabilityBus; owner OAuth tokens resolve from the encrypted D1 vault.
export const createConnector = options => new Connector(definition,options);
